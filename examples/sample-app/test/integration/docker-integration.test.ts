// 移植元: sample-app/src/test/kotlin/com/oghrk/sample/integration/DockerIntegrationTest.kt
//
// Testcontainers の PostgreSQL と Kafka で、サンプルアプリの配線(PublishMode BOTH + Read Model の更新 +
// プロセスマネージャー + Outbox Relay)が動くことを検証する
import {
  type AsyncEventHandler,
  createEventConsumer,
  createOutboxRelay,
  type DomainEvent,
  type OutboxRelay,
  type ReceivedMessage,
} from '@ts-es/core';
import { createKafkaEventPublisher, createKafkaEventSubscriber } from '@ts-es/kafka';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it, vi } from 'vitest';
import { useKafka } from '../../../../packages/testing/fixtures/kafka.ts';
import { registerUserCommand, updateUserInfoCommand } from '../../src/application/command/user.ts';
import { sampleEventSerializer } from '../../src/infrastructure/persistence/event-serializer.ts';
import { dispatchOk, useSampleApp } from '../support/sample-app.ts';

const TIMEOUT = 120_000;

/** 失敗のログ(Kafka の起動直後の配信失敗)はテストの出力に出さない */
const quietLogger = { warn: () => {}, error: () => {} };

/**
 * Outbox のエントリを 1 件以上配信するまで processOnce を繰り返す
 *
 * Kafka の起動直後は配信が一時的に失敗することがあるため、リトライ(PENDING のまま再試行)に合わせてポーリングする。
 */
async function publishPending(relay: OutboxRelay): Promise<number> {
  let processed = 0;
  await vi.waitFor(
    async () => {
      processed += await relay.processOnce();
      expect(processed).toBeGreaterThan(0);
    },
    { timeout: 30_000, interval: 500 },
  );
  return processed;
}

/** 購読してメッセージを 1 件受信したら購読を止める */
async function first(messages: AsyncIterable<ReceivedMessage>): Promise<ReceivedMessage> {
  for await (const message of messages) return message;
  return expect.fail('メッセージを受信する前に購読が終わった');
}

describe.runIf(await dockerTestsEnabled())('Docker 統合テスト', () => {
  const { sampleApp, postgres } = useSampleApp();
  const kafka = useKafka();

  describe('PostgreSQL', () => {
    it('マイグレーションでフレームワークと Read Model のテーブルが作られている', async () => {
      const { rows } = await postgres.pool.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );
      const tables = rows.map((row) => row.table_name);

      expect(tables).toEqual(
        expect.arrayContaining(['events', 'outbox', 'snapshots', 'saga_states', 'users']),
      );
    });

    it('ユーザーの登録から更新までの流れが動く', async () => {
      const app = sampleApp({ publishMode: 'BOTH' });

      const registration = await dispatchOk((raise) =>
        app.commandBus.dispatch(
          raise,
          registerUserCommand({ email: 'postgres-test@example.com', name: 'PostgreSQL Test User' }),
        ),
      );
      const { userId } = registration.aggregate;

      // Read Model
      expect(await app.queries.users.findById(userId)).toMatchObject({
        email: 'postgres-test@example.com',
      });

      // Outbox のエントリ(メールアドレスの予約と、プロセスマネージャーによるユーザーの登録)
      const pending = (await app.framework.outboxStore?.findByStatus('PENDING')) ?? [];
      expect(pending.map((entry) => entry.aggregateId)).toEqual(
        expect.arrayContaining([registration.aggregate.id, userId]),
      );

      // ユーザー情報の更新
      await dispatchOk((raise) =>
        app.commandBus.dispatch(
          raise,
          updateUserInfoCommand({
            userId,
            name: 'Updated PostgreSQL User',
            bio: 'Testing with PostgreSQL',
          }),
        ),
      );
      expect(await app.queries.users.findById(userId)).toMatchObject({
        name: 'Updated PostgreSQL User',
        bio: 'Testing with PostgreSQL',
      });
    });
  });

  describe('Kafka', () => {
    it(
      'Outbox Relay 経由で Kafka にイベントを配信できる',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const subscriber = createKafkaEventSubscriber(kafka.config);
        try {
          const app = sampleApp({ publishMode: 'BOTH', eventPublisher: publisher });

          const registration = await dispatchOk((raise) =>
            app.commandBus.dispatch(
              raise,
              registerUserCommand({ email: 'kafka-test@example.com', name: 'Kafka Test User' }),
            ),
          );
          expect(await app.framework.outboxStore?.findPending(10)).not.toHaveLength(0);

          // フレームワークが配線した Outbox Relay で配信する
          const relay = app.framework.outboxRelay;
          if (relay === undefined) return expect.fail('Outbox Relay が配線されていない');
          expect(await publishPending(relay)).toBeGreaterThan(0);
          expect(await app.framework.outboxStore?.findByStatus('PROCESSED')).not.toHaveLength(0);

          // Kafka からメッセージを受信できる
          const message = await first(subscriber.subscribe(['events.user'], 'test-consumer'));
          expect(message.headers.eventType).toBe('user.registered');
          expect(message.key).toBe(registration.aggregate.userId);
        } finally {
          await subscriber.close();
          await publisher.close();
        }
      },
      TIMEOUT,
    );

    it(
      'PublishMode BOTH で同期(Read Model)と非同期(Outbox → Kafka)の両方が動く',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const subscriber = createKafkaEventSubscriber(kafka.config);
        try {
          const app = sampleApp({ publishMode: 'BOTH', eventPublisher: publisher });

          // 1. ユーザー登録
          const registration = await dispatchOk((raise) =>
            app.commandBus.dispatch(
              raise,
              registerUserCommand({ email: 'e2e-test@example.com', name: 'E2E Test User' }),
            ),
          );

          // 2. 同期: Read Model はすぐに更新されている
          expect(await app.queries.users.findById(registration.aggregate.userId)).toMatchObject({
            name: 'E2E Test User',
          });

          // 3. 非同期: Outbox にエントリがある
          expect(await app.framework.outboxStore?.findPending(10)).not.toHaveLength(0);

          // 4. Outbox Relay で配信する
          const relay = app.framework.outboxRelay;
          if (relay === undefined) return expect.fail('Outbox Relay が配線されていない');
          await publishPending(relay);

          // 5. Kafka にメールアドレスの予約が届いている
          const message = await first(
            subscriber.subscribe(['events.emailregistration'], 'e2e-test-consumer'),
          );
          expect(message.headers.eventType).toBe('EmailReserved');

          // 6. Outbox のエントリは PROCESSED
          expect(await app.framework.outboxStore?.findByStatus('PROCESSED')).not.toHaveLength(0);
        } finally {
          await subscriber.close();
          await publisher.close();
        }
      },
      TIMEOUT,
    );
  });

  describe('EventConsumer', () => {
    it(
      'EventConsumer 経由で Kafka からイベントを受信できる',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const app = sampleApp({ publishMode: 'BOTH' });

        const received: DomainEvent[] = [];
        const handler: AsyncEventHandler = {
          // ワイヤ上の eventType はイベントの type(永続化識別子)
          handledEventTypes: new Set(['user.registered']),
          handle: async (event) => {
            received.push(event);
          },
        };
        const consumer = createEventConsumer({
          subscriber: createKafkaEventSubscriber(kafka.config),
          config: { groupId: 'event-consumer-test', autoCommit: true },
          eventSerializer: sampleEventSerializer,
        });
        consumer.addHandler('events.user', handler);
        consumer.start();
        try {
          const registration = await dispatchOk((raise) =>
            app.commandBus.dispatch(
              raise,
              registerUserCommand({
                email: 'consumer-test@example.com',
                name: 'Consumer Test User',
              }),
            ),
          );

          // Outbox Relay → Kafka(Kafka の起動直後の失敗はバックオフなしで再試行する)
          const outboxStore = app.framework.outboxStore;
          if (outboxStore === undefined) return expect.fail('Outbox ストアが配線されていない');
          const relay = createOutboxRelay({
            outboxStore,
            eventPublisher: publisher,
            config: { retryBackoff: 0 },
            logger: quietLogger,
          });
          await publishPending(relay);

          // EventConsumer がイベントを受信するまで待つ(トピックには前のテストのイベントも残っている)
          await vi.waitFor(
            () =>
              expect(received).toContainEqual(
                expect.objectContaining({
                  type: 'user.registered',
                  userId: registration.aggregate.userId,
                }),
              ),
            { timeout: 30_000, interval: 200 },
          );
        } finally {
          await consumer.stop();
          await publisher.close();
        }
      },
      TIMEOUT,
    );
  });
});
