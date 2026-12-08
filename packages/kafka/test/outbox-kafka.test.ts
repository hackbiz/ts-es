// 移植元: integration-tests/src/test/kotlin/com/oghrk/es/integration/MultiInstanceOutboxKafkaTest.kt
//
// Outbox Relay の二重起動 + Kafka の一時停止と再開、およびインスタンスのクラッシュ後の lease 失効による
// 回収を検証する。PostgreSQL と Kafka のコンテナを使うため Docker が必要。
//
// 検証する不変条件:
// - Kafka の一時停止と再開をまたいでもイベントの欠落がない(at-least-once)
// - 同一集約(= partitionKey)内の配信順序が保たれる
// - DEAD(恒久失敗)が発生しない
// - クレームを持つインスタンスのクラッシュ後、lease の失効で他のインスタンスが回収する
import { createOutboxRelay, type OutboxRelayConfig, outboxEntry } from '@ts-es/core';
import { createPostgresDatabase, createPostgresOutboxStore } from '@ts-es/postgres';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it, vi } from 'vitest';
import { useKafka } from '../../testing/fixtures/kafka.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createKafkaEventPublisher, createKafkaEventSubscriber } from '../src/index.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const entry = (aggregateId: string, sequence: number, topic: string) =>
  outboxEntry({
    aggregateId,
    aggregateType: 'Item',
    eventType: 'ItemNumbered',
    payload: new TextEncoder().encode(String(sequence)),
    metadata: new Uint8Array(),
    topic,
    partitionKey: aggregateId,
  });

/** 失敗のログ(一時停止中の配信失敗)はテストの出力に出さない */
const silentLogger = { warn: () => {}, error: () => {} };

describe.runIf(await dockerTestsEnabled())('Outbox → Kafka → Consumer', () => {
  const postgres = usePostgres({ truncate: ['outbox'] });
  const kafka = useKafka();
  const setup = () => createPostgresOutboxStore(createPostgresDatabase(postgres.pool));

  describe('シナリオ②: Relay 二重起動 + Kafka 一時停止と再開', () => {
    it(
      '全イベントが欠落なく配信され、同一集約の順序が保たれ、DEAD が発生しない',
      async () => {
        const store = setup();
        const topic = 'it.events.faults';
        const relayConfig: Partial<OutboxRelayConfig> = {
          pollingInterval: 50,
          retryBackoff: 0,
          claimLease: 5 * SECOND,
          maxRetryCount: 100,
        };
        const publisherA = createKafkaEventPublisher(kafka.config);
        const publisherB = createKafkaEventPublisher(kafka.config);
        const relayA = createOutboxRelay({
          outboxStore: store,
          eventPublisher: publisherA,
          config: { ...relayConfig, instanceId: 'relay-A' },
          logger: silentLogger,
        });
        const relayB = createOutboxRelay({
          outboxStore: store,
          eventPublisher: publisherB,
          config: { ...relayConfig, instanceId: 'relay-B' },
          logger: silentLogger,
        });

        // 受信側: 集約ごとに受信した順で番号を記録する(at-least-once のため重複は許容し、除いて数える)
        const received = new Map<string, number[]>();
        const subscriber = createKafkaEventSubscriber(kafka.config);
        const consuming = (async () => {
          for await (const message of subscriber.subscribe([topic], 'it-faults-group')) {
            const aggregateId = message.headers.aggregateId ?? '';
            const sequence = Number(new TextDecoder().decode(message.payload));
            const list = received.get(aggregateId) ?? [];
            if (!list.includes(sequence)) received.set(aggregateId, [...list, sequence]);
          }
        })();
        const receivedCount = () =>
          [...received.values()].reduce((sum, list) => sum + list.length, 0);

        try {
          relayA.start();
          relayB.start();

          // 前半を投入
          const aggregates = Array.from({ length: 20 }, (_, index) => `agg-${index + 1}`);
          for (const aggregateId of aggregates.slice(0, 10)) {
            await store.saveAll([1, 2, 3].map((n) => entry(aggregateId, n, topic)));
          }

          // 前半が届いてから停止する(移植元は待たない)。公開側と購読側の両方が動いている最中に止める
          await vi.waitFor(() => expect(receivedCount()).toBe(30), {
            timeout: MINUTE,
            interval: 100,
          });

          // Kafka を一時停止 → 配信が滞留する(「停止」であって「喪失」ではない)
          await kafka.pause();
          try {
            // 停止中に後半を投入
            for (const aggregateId of aggregates.slice(10)) {
              await store.saveAll([1, 2, 3].map((n) => entry(aggregateId, n, topic)));
            }
            await new Promise((resolve) => setTimeout(resolve, 3 * SECOND));
          } finally {
            await kafka.unpause();
          }

          // 再開後、全 60 イベントが欠落なく届く
          await vi.waitFor(() => expect(receivedCount()).toBe(60), {
            timeout: 2 * MINUTE,
            interval: 200,
          });

          // 同一集約内の順序が保たれている(partitionKey = aggregateId で単一パーティション)
          for (const aggregateId of aggregates) {
            expect(received.get(aggregateId)).toEqual([1, 2, 3]);
          }

          // 恒久失敗なし・全件処理済み
          expect(await store.findByStatus('DEAD', 100)).toEqual([]);
          await vi.waitFor(async () => expect(await store.findPending(100)).toEqual([]), {
            timeout: 10 * SECOND,
            interval: 200,
          });
        } finally {
          await relayA.stop();
          await relayB.stop();
          await subscriber.close();
          await consuming;
          await publisherA.close();
          await publisherB.close();
        }
      },
      3 * MINUTE,
    );
  });

  describe('シナリオ⑤: クレームを持つインスタンスのクラッシュ', () => {
    it(
      'lease の失効後に別のインスタンスが未処理のエントリを回収する',
      async () => {
        const store = setup();
        const topic = 'it.events.crash';
        await store.saveAll([1, 2, 3].map((n) => entry('agg-crash', n, topic)));

        // インスタンス A がクレームした直後にクラッシュした(処理せず放置した)とみなす
        const now = new Date();
        const claimed = await store.claimPending(
          'crashed-instance',
          10,
          new Date(now.getTime() + 2 * SECOND),
          now,
        );
        expect(claimed).toHaveLength(3);

        // lease の有効中は B からはクレームできない(A の処理中を尊重する)
        expect(
          await store.claimPending('relay-B', 10, new Date(Date.now() + MINUTE), new Date()),
        ).toEqual([]);

        // B の Relay を起動 → lease の失効後にポーリングが回収して配信する
        const publisher = createKafkaEventPublisher(kafka.config);
        const relayB = createOutboxRelay({
          outboxStore: store,
          eventPublisher: publisher,
          config: { pollingInterval: 100, retryBackoff: 0, instanceId: 'relay-B' },
          logger: silentLogger,
        });
        try {
          relayB.start();
          await vi.waitFor(
            async () => {
              expect(await store.findPending(10)).toEqual([]);
              expect(await store.findByStatus('PROCESSED', 10)).toHaveLength(3);
            },
            { timeout: 30 * SECOND, interval: 200 },
          );
        } finally {
          await relayB.stop();
          await publisher.close();
        }
      },
      MINUTE,
    );
  });
});
