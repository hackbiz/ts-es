// 移植元: framework-kafka/src/test/kotlin/com/oghrk/es/messaging/kafka/KafkaEventIntegrationTest.kt
//
// 実 Kafka ブローカーに対して publish → subscribe の往復を検証する。Docker が必要。
// 移植元にない購読の終了(close)・リバランス・DLQ のテストを追加した(issue #8 の作業項目)
import { createEventConsumer, type ReceivedMessage } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { useKafka } from '../../testing/fixtures/kafka.ts';
import {
  createKafkaEventPublisher,
  createKafkaEventSubscriber,
  KafkaConfig,
} from '../src/index.ts';

const TIMEOUT = 60_000;

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (payload: Uint8Array) => new TextDecoder().decode(payload);

/** `count` 件受信したら反復を終える(購読を止める)。`each` は受信ごとに呼ぶ */
async function take(
  messages: AsyncIterable<ReceivedMessage>,
  count: number,
  each?: (message: ReceivedMessage) => Promise<void>,
): Promise<ReceivedMessage[]> {
  const received: ReceivedMessage[] = [];
  for await (const message of messages) {
    await each?.(message);
    received.push(message);
    if (received.length >= count) break;
  }
  return received;
}

const first = async (messages: AsyncIterable<ReceivedMessage>): Promise<ReceivedMessage> => {
  const [message] = await take(messages, 1);
  if (message === undefined) throw new Error('メッセージを受信する前に購読が終わった');
  return message;
};

describe.runIf(await dockerTestsEnabled())('Kafka', () => {
  const kafka = useKafka();

  describe('KafkaEventPublisher と KafkaEventSubscriber', () => {
    it(
      'publish したメッセージを subscribe で受信できる(topic / key / payload / headers が往復する)',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const subscriber = createKafkaEventSubscriber(kafka.config);
        const topic = 'test.events.single';

        await publisher.publish(topic, 'key-1', encode('payload-1'), { h1: 'v1' });
        const received = await first(subscriber.subscribe([topic], 'group-single'));

        expect(received.topic).toBe(topic);
        expect(received.partition).toBe(0);
        expect(received.offset).toBe(0);
        expect(received.key).toBe('key-1');
        expect(decode(received.payload)).toBe('payload-1');
        expect(received.headers).toEqual({ h1: 'v1' });
        expect(received.timestamp).toBeGreaterThan(0);
        // ペイロードはクライアントのバッファではなく、コピーしたプレーンな Uint8Array
        expect(Object.getPrototypeOf(received.payload)).toBe(Uint8Array.prototype);

        await subscriber.close();
        await publisher.close();
      },
      TIMEOUT,
    );

    it(
      'publishBatch で複数メッセージを配信できる',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const subscriber = createKafkaEventSubscriber(kafka.config);
        const topic = 'test.events.batch';

        await publisher.publishBatch([
          { topic, key: 'k1', payload: encode('p1') },
          { topic, key: 'k2', payload: encode('p2') },
          { topic, key: 'k3', payload: encode('p3') },
        ]);
        const received = await take(subscriber.subscribe([topic], 'group-batch'), 3);

        expect(received.map((message) => decode(message.payload)).sort()).toEqual([
          'p1',
          'p2',
          'p3',
        ]);

        await subscriber.close();
        await publisher.close();
      },
      TIMEOUT,
    );

    it(
      '空の publishBatch は何もしない',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);

        await expect(publisher.publishBatch([])).resolves.toBeUndefined();

        await publisher.close();
      },
      TIMEOUT,
    );
  });

  describe('オフセットコミット', () => {
    it(
      'commit したオフセットが実際に反映され、同一グループの再接続で再配信されない',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const topic = 'test.events.commit';
        const group = 'group-commit';

        await publisher.publish(topic, 'k1', encode('first'));
        await publisher.publish(topic, 'k1', encode('second'));

        const subscriber1 = createKafkaEventSubscriber(kafka.config);
        const received = await take(subscriber1.subscribe([topic], group), 1, (message) =>
          message.commit(),
        );
        expect(received.map((message) => decode(message.payload))).toEqual(['first']);
        await subscriber1.close();

        // 再接続: コミット済みオフセットの次(= second)から配信される
        const subscriber2 = createKafkaEventSubscriber(kafka.config);
        const next = await first(subscriber2.subscribe([topic], group));
        expect(decode(next.payload)).toBe('second');

        await subscriber2.close();
        await publisher.close();
      },
      TIMEOUT,
    );

    it(
      '複数メッセージのコミットがマージされて反映される',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const topic = 'test.events.commit-merge';
        const group = 'group-commit-merge';

        for (let n = 0; n < 3; n++) await publisher.publish(topic, 'k1', encode(`msg-${n}`));

        const subscriber1 = createKafkaEventSubscriber(kafka.config);
        const received = await take(subscriber1.subscribe([topic], group), 3, (message) =>
          message.commit(),
        );
        expect(received).toHaveLength(3);
        await subscriber1.close();

        // 3 件コミット済みなので、再接続では 4 件目だけが配信される
        await publisher.publish(topic, 'k1', encode('msg-3'));
        const subscriber2 = createKafkaEventSubscriber(kafka.config);
        const next = await first(subscriber2.subscribe([topic], group));
        expect(decode(next.payload)).toBe('msg-3');

        await subscriber2.close();
        await publisher.close();
      },
      TIMEOUT,
    );

    it(
      '購読の終了後の commit は例外で失敗する(黙殺されない)',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const topic = 'test.events.commit-closed';
        await publisher.publish(topic, 'k1', encode('late'));

        const subscriber = createKafkaEventSubscriber(kafka.config);
        // first は 1 件受信した後に反復を終える(購読を止める)
        const message = await first(subscriber.subscribe([topic], 'group-commit-closed'));

        await expect(message.commit()).rejects.toThrow(
          'Kafka consumer is closed; offset commit was not performed',
        );

        await subscriber.close();
        await publisher.close();
      },
      TIMEOUT,
    );
  });

  describe('購読の終了', () => {
    it(
      'close すると受信待ちの購読が終わり、以降の subscribe はすぐに終わる',
      async () => {
        const subscriber = createKafkaEventSubscriber(kafka.config);
        const topic = 'test.events.close';
        const publisher = createKafkaEventPublisher(kafka.config);
        await publisher.publish(topic, 'k1', encode('only'));

        const messages = subscriber.subscribe([topic], 'group-close');
        const iterator = messages[Symbol.asyncIterator]();
        const received = await iterator.next();
        expect(received.done).toBe(false);

        // 次のメッセージを待っている間に close する
        const waiting = iterator.next();
        await subscriber.close();
        await expect(waiting).resolves.toEqual({ done: true, value: undefined });

        await expect(take(subscriber.subscribe([topic], 'group-close'), 1)).resolves.toEqual([]);

        await publisher.close();
      },
      TIMEOUT,
    );
  });

  describe('バックプレッシャ', () => {
    it(
      '下流バッファ容量を大きく超えるメッセージでも遅い consumer に全件届く',
      async () => {
        // バッファ 8 に対し 200 件 + 下流の処理遅延。バッファが満杯の間はフェッチを止める
        const publisher = createKafkaEventPublisher(kafka.config);
        const subscriber = createKafkaEventSubscriber(
          KafkaConfig.create({ ...kafka.config, subscriberBufferCapacity: 8 }),
        );
        const topic = 'test.events.backpressure';
        const total = 200;

        await publisher.publishBatch(
          Array.from({ length: total }, (_, index) => ({
            topic,
            key: `key-${index + 1}`,
            payload: encode(`payload-${index + 1}`),
          })),
        );

        const received = await take(
          subscriber.subscribe([topic], 'group-backpressure'),
          total,
          async (message) => {
            await new Promise((resolve) => setTimeout(resolve, 10)); // 遅い consumer
            await message.commit();
          },
        );

        expect(received).toHaveLength(total);
        // 全件が欠落・重複なく届く(key で確認)
        expect(new Set(received.map((message) => message.key)).size).toBe(total);

        await subscriber.close();
        await publisher.close();
      },
      TIMEOUT,
    );
  });

  describe('リバランス', () => {
    it(
      '同じグループの別インスタンスが、コミット済みオフセットの次から引き継ぐ',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const topic = 'test.events.rebalance';
        const group = 'group-rebalance';
        for (let n = 0; n < 10; n++) await publisher.publish(topic, 'k1', encode(`msg-${n}`));

        // A が 5 件を処理してコミットし、購読を続けたまま B が同じグループに参加する
        const subscriberA = createKafkaEventSubscriber(kafka.config);
        const iteratorA = subscriberA.subscribe([topic], group)[Symbol.asyncIterator]();
        for (let n = 0; n < 5; n++) {
          const result = await iteratorA.next();
          if (result.done) throw new Error('A の購読が終わった');
          await result.value.commit();
        }
        const subscriberB = createKafkaEventSubscriber(kafka.config);
        const messagesB = subscriberB.subscribe([topic], group);
        const receivedB = take(messagesB, 5);

        // A がグループを抜けると、パーティションは B に割り当てられる
        await subscriberA.close();

        expect((await receivedB).map((message) => decode(message.payload))).toEqual([
          'msg-5',
          'msg-6',
          'msg-7',
          'msg-8',
          'msg-9',
        ]);

        await subscriberB.close();
        await publisher.close();
      },
      TIMEOUT,
    );
  });

  describe('DLQ', () => {
    it(
      'EventConsumer の DEAD_LETTER で、処理に失敗したメッセージが <topic>.dlq に退避される',
      async () => {
        const publisher = createKafkaEventPublisher(kafka.config);
        const topic = 'test.events.poison';
        const consumer = createEventConsumer({
          subscriber: createKafkaEventSubscriber(kafka.config),
          config: {
            groupId: 'group-poison',
            errorStrategy: 'DEAD_LETTER',
            dlq: { publisher, maxDeliveryAttempts: 2, retryBackoff: 10 },
          },
          logger: { warn: () => {}, error: () => {} },
        });
        consumer.onMessage(topic, async () => {
          throw new Error('poison');
        });
        consumer.start();

        await publisher.publish(topic, 'k1', encode('poison-payload'), { eventType: 'Poison' });

        const dlqSubscriber = createKafkaEventSubscriber(kafka.config);
        const dead = await first(
          dlqSubscriber.subscribe([KafkaConfig.dlqTopicFor(topic)], 'group-poison-dlq'),
        );

        expect(dead.key).toBe('k1');
        expect(decode(dead.payload)).toBe('poison-payload');
        expect(dead.headers).toMatchObject({
          eventType: 'Poison',
          'dlq.original-topic': topic,
          'dlq.original-partition': '0',
          'dlq.original-offset': '0',
          'dlq.error-message': 'poison',
          'dlq.delivery-attempts': '2',
        });

        await consumer.stop();
        await dlqSubscriber.close();
        await publisher.close();
      },
      TIMEOUT,
    );
  });
});
