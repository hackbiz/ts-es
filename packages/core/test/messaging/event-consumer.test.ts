// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/messaging/EventConsumerTest.kt
//
// 移植元はメッセージの送信後に delay(200) で待つが、ここでは処理が終わるまで待つ(settle)か、
// フェイクタイマーで時間を進めて決定的に検証する。close() と CoroutineScope の注入のテストは、
// 外部の AbortSignal のテストに置き換えた
import { createInMemoryEventSubscriber, createRecordingEventPublisher } from '@ts-es/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CounterCreated,
  CounterId,
  type CounterIncremented,
  counterEventSerializer,
} from '../../../testing/fixtures/counter.ts';
import {
  type AsyncEventHandler,
  createEventConsumer,
  type DomainEvent,
  type EventConsumerConfig,
  type EventSerializer,
  type ReceivedMessage,
  receivedMessage,
} from '../../src/index.ts';

/** 受信したメッセージの処理(マイクロタスクの連鎖)が終わるまで待つ */
const settle = () => new Promise((resolve) => setImmediate(resolve));

const createdMessage = (
  options: { topic?: string; commit?: () => Promise<void>; offset?: number } = {},
) => {
  const event: CounterCreated = {
    type: 'CounterCreated',
    counterId: CounterId.generate(),
    initialValue: 10,
  };
  return receivedMessage({
    topic: options.topic ?? 'test-topic',
    partition: 0,
    offset: options.offset ?? 0,
    key: 'counter-1',
    payload: counterEventSerializer.serialize(event),
    headers: { eventType: 'CounterCreated' },
    timestamp: Date.now(),
    ...(options.commit !== undefined && { commit: options.commit }),
  });
};

const incrementedMessage = () => {
  const event: CounterIncremented = {
    type: 'CounterIncremented',
    counterId: CounterId.generate(),
    amount: 5,
  };
  return receivedMessage({
    topic: 'test-topic',
    partition: 0,
    offset: 1,
    key: 'counter-1',
    payload: counterEventSerializer.serialize(event),
    headers: { eventType: 'CounterIncremented' },
    timestamp: Date.now(),
  });
};

const setup = (
  config: Partial<EventConsumerConfig> = {},
  options: { eventSerializer?: EventSerializer; signal?: AbortSignal } = {},
) => {
  const subscriber = createInMemoryEventSubscriber();
  const logs: string[] = [];
  const consumer = createEventConsumer({
    subscriber,
    config: { groupId: 'test-group', ...config },
    eventSerializer: options.eventSerializer ?? counterEventSerializer,
    logger: {
      warn: (message) => logs.push(`warn: ${message}`),
      error: (message) => logs.push(`error: ${message}`),
    },
    ...(options.signal !== undefined && { signal: options.signal }),
  });
  return { subscriber, consumer, logs };
};

describe('createEventConsumer', () => {
  describe('addHandler(クラスベースのハンドラー)', () => {
    const recordingHandler = (handledEventTypes: readonly string[]) => {
      const received: DomainEvent[] = [];
      const handler: AsyncEventHandler = {
        handledEventTypes: new Set(handledEventTypes),
        handle: async (event) => {
          received.push(event);
        },
      };
      return { handler, received };
    };

    it('handledEventTypes に含まれるイベントを受信する', async () => {
      const { subscriber, consumer } = setup();
      const { handler, received } = recordingHandler(['CounterCreated']);

      consumer.addHandler('test-topic', handler);
      consumer.start();
      await subscriber.send(createdMessage());
      await settle();
      await consumer.stop();

      expect(received).toMatchObject([{ type: 'CounterCreated', initialValue: 10 }]);
    });

    it('handledEventTypes に含まれないイベントはスキップされる', async () => {
      const { subscriber, consumer } = setup();
      const { handler, received } = recordingHandler(['CounterCreated']);

      consumer.addHandler('test-topic', handler);
      consumer.start();
      // CounterIncremented を送信(ハンドラーは CounterCreated のみ受け付ける)
      await subscriber.send(incrementedMessage());
      await settle();
      await consumer.stop();

      expect(received).toEqual([]);
    });

    it('複数のトピックに登録できる', async () => {
      const { subscriber, consumer } = setup();
      const { handler, received } = recordingHandler(['CounterCreated']);

      consumer.addHandler(['topic-a', 'topic-b'], handler);
      consumer.start();
      await subscriber.send(createdMessage({ topic: 'topic-a' }));
      await subscriber.send(createdMessage({ topic: 'topic-b' }));
      await settle();
      await consumer.stop();

      expect(received).toHaveLength(2);
    });
  });

  describe('onMessage(受信メッセージのハンドラー)', () => {
    it('ReceivedMessage をそのまま受信できる', async () => {
      const { subscriber, consumer } = setup();
      const received: ReceivedMessage[] = [];

      consumer.onMessage('test-topic', async (message) => {
        received.push(message);
      });
      consumer.start();
      await subscriber.send(createdMessage());
      await settle();
      await consumer.stop();

      expect(received).toMatchObject([{ key: 'counter-1' }]);
    });
  });

  describe('onEvent(デシリアライズ済みイベントのハンドラー)', () => {
    it('デシリアライズ済みの DomainEvent を受信できる', async () => {
      const { subscriber, consumer } = setup();
      const received: DomainEvent[] = [];

      consumer.onEvent('test-topic', async (event) => {
        received.push(event);
      });
      consumer.start();
      await subscriber.send(createdMessage());
      await settle();
      await consumer.stop();

      expect(received).toMatchObject([{ type: 'CounterCreated', initialValue: 10 }]);
    });

    it('schemaVersion ヘッダーがあればその値で、無ければ現在のバージョンでデシリアライズする', async () => {
      const versions: number[] = [];
      const eventSerializer: EventSerializer = {
        ...counterEventSerializer,
        currentSchemaVersion: () => 7,
        deserialize: (payload, eventType, schemaVersion) => {
          versions.push(schemaVersion);
          return counterEventSerializer.deserialize(payload, eventType, schemaVersion);
        },
      };
      const { subscriber, consumer } = setup({}, { eventSerializer });

      consumer.onEvent('test-topic', async () => {});
      consumer.start();
      const message = createdMessage();
      await subscriber.send({ ...message, headers: { ...message.headers, schemaVersion: '2' } });
      await subscriber.send(createdMessage());
      await settle();
      await consumer.stop();

      expect(versions).toEqual([2, 7]);
    });

    it('EventSerializer が無いとハンドラーのエラーとして扱う', async () => {
      const subscriber = createInMemoryEventSubscriber();
      const errors: unknown[] = [];
      const consumer = createEventConsumer({
        subscriber,
        config: { groupId: 'g', errorHandler: (_message, error) => void errors.push(error) },
        logger: { warn: () => {}, error: () => {} },
      });

      consumer.onEvent('test-topic', async () => {});
      consumer.start();
      await subscriber.send(createdMessage());
      await settle();
      await consumer.stop();

      expect(errors).toMatchObject([
        { message: 'EventSerializer is required for event deserialization.' },
      ]);
    });
  });

  describe('エラーハンドリング', () => {
    it('LOG_AND_CONTINUE: ハンドラーの例外時もログを出して次のメッセージを処理する', async () => {
      const { subscriber, consumer, logs } = setup({ errorStrategy: 'LOG_AND_CONTINUE' });
      let processed = 0;

      consumer.onMessage('test-topic', async () => {
        processed++;
        if (processed === 1) throw new Error('Test error');
      });
      consumer.start();
      await subscriber.send(createdMessage());
      await subscriber.send(createdMessage({ offset: 1 }));
      await settle();
      await consumer.stop();

      expect(processed).toBe(2);
      expect(logs).toEqual([
        'error: Error processing message from topic=test-topic partition=0 offset=0: Test error',
      ]);
    });

    it('STOP_ON_ERROR: ハンドラーの例外時に停止する', async () => {
      const { subscriber, consumer } = setup({ errorStrategy: 'STOP_ON_ERROR' });
      let processed = 0;

      consumer.onMessage('test-topic', async () => {
        processed++;
        throw new Error('Test error');
      });
      consumer.start();
      expect(consumer.isRunning).toBe(true);

      await subscriber.send(createdMessage());
      await settle();

      expect(consumer.isRunning).toBe(false);
      await subscriber.send(createdMessage({ offset: 1 }));
      await settle();
      expect(processed).toBe(1);
      await consumer.stop();
    });

    it('カスタムの errorHandler が呼び出される', async () => {
      const errors: { message: ReceivedMessage; error: unknown }[] = [];
      const { subscriber, consumer } = setup({
        errorStrategy: 'LOG_AND_CONTINUE',
        errorHandler: async (message, error) => {
          errors.push({ message, error });
        },
      });

      consumer.onMessage('test-topic', async () => {
        throw new Error('Custom error');
      });
      consumer.start();
      await subscriber.send(createdMessage());
      await settle();
      await consumer.stop();

      expect(errors).toMatchObject([
        { message: { topic: 'test-topic' }, error: { message: 'Custom error' } },
      ]);
    });
  });

  describe('ライフサイクル', () => {
    it('開始後にハンドラーを登録すると例外を投げる', async () => {
      const { consumer } = setup();
      consumer.onMessage('test-topic', async () => {});
      consumer.start();

      expect(() => consumer.onMessage('another-topic', async () => {})).toThrow(
        'Cannot register handlers after EventConsumer has started.',
      );
      await consumer.stop();
    });

    it('ハンドラー未登録で開始すると例外を投げる', () => {
      const { consumer } = setup();

      expect(() => consumer.start()).toThrow(
        'No handlers registered. Register at least one handler before starting.',
      );
    });

    it('実行中に開始すると例外を投げる', async () => {
      const { consumer } = setup();
      consumer.onMessage('test-topic', async () => {});
      consumer.start();

      expect(() => consumer.start()).toThrow('EventConsumer is already running.');
      await consumer.stop();
    });

    it('stop は処理中のメッセージの完了を待ち、購読を閉じる', async () => {
      const { subscriber, consumer } = setup();
      const release = Promise.withResolvers<void>();
      const processed: number[] = [];
      let committed = false;
      consumer.onMessage('test-topic', async (message) => {
        await release.promise;
        processed.push(message.offset);
      });
      consumer.start();
      await subscriber.send(
        createdMessage({
          commit: async () => {
            committed = true;
          },
        }),
      );
      await settle();

      let stopped = false;
      const stopping = consumer.stop().then(() => {
        stopped = true;
      });
      await settle();
      expect(stopped).toBe(false);
      expect(consumer.isRunning).toBe(false);

      release.resolve();
      await stopping;
      expect(processed).toEqual([0]);
      expect(committed).toBe(true);

      // 購読は閉じている
      await subscriber.send(createdMessage({ offset: 1 }));
      await settle();
      expect(processed).toEqual([0]);
    });

    it('購読自体が失敗したらログを出して停止する', async () => {
      const logs: string[] = [];
      const consumer = createEventConsumer({
        subscriber: {
          // biome-ignore lint/correctness/useYield: 最初の受信で失敗する購読
          subscribe: async function* () {
            throw new Error('broker disconnected');
          },
          close: async () => {},
        },
        config: { groupId: 'g' },
        logger: { warn: () => {}, error: (message) => logs.push(message) },
      });
      consumer.onMessage('test-topic', async () => {});

      consumer.start();
      await settle();

      expect(consumer.isRunning).toBe(false);
      expect(logs).toEqual([
        'EventConsumer stopped due to an unexpected error: broker disconnected',
      ]);
      await consumer.stop();
    });

    it('外部の signal を abort すると停止し、stop は外部の signal を abort しない', async () => {
      const controller = new AbortController();
      const { subscriber, consumer } = setup({}, { signal: controller.signal });
      const processed: number[] = [];
      consumer.onMessage('test-topic', async (message) => {
        processed.push(message.offset);
      });

      consumer.start();
      await consumer.stop();
      expect(controller.signal.aborted).toBe(false);

      consumer.start();
      controller.abort();
      expect(consumer.isRunning).toBe(false);
      await consumer.stop();
      await subscriber.send(createdMessage());
      await settle();

      // abort 済みの signal では再開しない
      consumer.start();
      await subscriber.send(createdMessage({ offset: 1 }));
      await settle();
      expect(consumer.isRunning).toBe(false);
      expect(processed).toEqual([]);
    });
  });

  describe('autoCommit', () => {
    const run = async (autoCommit: boolean) => {
      const { subscriber, consumer } = setup({ autoCommit });
      let committed = false;
      consumer.onMessage('test-topic', async () => {});
      consumer.start();
      await subscriber.send(
        createdMessage({
          commit: async () => {
            committed = true;
          },
        }),
      );
      await settle();
      await consumer.stop();
      return committed;
    };

    it('autoCommit=true ならハンドラーの処理後にコミットする', async () => {
      expect(await run(true)).toBe(true);
    });

    it('autoCommit=false ならコミットしない', async () => {
      expect(await run(false)).toBe(false);
    });

    it('ハンドラーが失敗したメッセージはコミットしない', async () => {
      const { subscriber, consumer } = setup();
      let committed = false;
      consumer.onMessage('test-topic', async () => {
        throw new Error('boom');
      });
      consumer.start();
      await subscriber.send(
        createdMessage({
          commit: async () => {
            committed = true;
          },
        }),
      );
      await settle();
      await consumer.stop();

      expect(committed).toBe(false);
    });
  });

  describe('複数ハンドラー', () => {
    it('同一トピックへの複数ハンドラーがすべて実行される', async () => {
      const { subscriber, consumer } = setup();
      const called: string[] = [];

      consumer.onMessage('test-topic', async () => void called.push('handler1'));
      consumer.onMessage('test-topic', async () => void called.push('handler2'));
      consumer.start();
      await subscriber.send(createdMessage());
      await settle();
      await consumer.stop();

      expect(called).toEqual(['handler1', 'handler2']);
    });
  });

  describe('ErrorStrategy.DEAD_LETTER', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: 1_700_000_000_000 });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('DLQ の設定が無いと構築時に例外を投げる', () => {
      expect(() => setup({ errorStrategy: 'DEAD_LETTER' })).toThrow(
        "ErrorStrategy 'DEAD_LETTER' requires DlqConfig (EventConsumerConfig.dlq).",
      );
    });

    it('maxDeliveryAttempts が 1 未満だと構築時に例外を投げる', () => {
      const publisher = createRecordingEventPublisher();
      expect(() =>
        setup({ errorStrategy: 'DEAD_LETTER', dlq: { publisher, maxDeliveryAttempts: 0 } }),
      ).toThrow('maxDeliveryAttempts must be >= 1');
    });

    it('maxDeliveryAttempts 回失敗すると DLQ トピックへ publish してコミットする', async () => {
      const dlqPublisher = createRecordingEventPublisher();
      const { subscriber, consumer, logs } = setup({
        errorStrategy: 'DEAD_LETTER',
        dlq: { publisher: dlqPublisher, maxDeliveryAttempts: 3, retryBackoff: 1000 },
      });
      let attempts = 0;
      let committed = false;
      consumer.onMessage('test-topic', async () => {
        attempts++;
        throw new TypeError('poison message');
      });
      consumer.start();

      const message = createdMessage({
        commit: async () => {
          committed = true;
        },
      });
      await subscriber.send(message);
      await vi.advanceTimersByTimeAsync(3000);
      await consumer.stop();

      expect(attempts).toBe(3);
      expect(dlqPublisher.published).toEqual([
        {
          topic: 'test-topic.dlq',
          key: 'counter-1',
          payload: message.payload,
          headers: {
            eventType: 'CounterCreated',
            'dlq.original-topic': 'test-topic',
            'dlq.original-partition': '0',
            'dlq.original-offset': '0',
            'dlq.error-class': 'TypeError',
            'dlq.error-message': 'poison message',
            'dlq.delivery-attempts': '3',
            'dlq.failed-at': '1700000003000',
          },
        },
      ]);
      // poison message でパーティションが詰まらないよう、DLQ に退避した後はコミットする
      expect(committed).toBe(true);
      expect(logs).toEqual([
        'warn: Handler failed (attempt 1/3) for topic=test-topic partition=0 offset=0: poison message',
        'warn: Handler failed (attempt 2/3) for topic=test-topic partition=0 offset=0: poison message',
        'error: Message moved to DLQ topic=test-topic.dlq after 3 attempts (original topic=test-topic partition=0 offset=0): poison message',
      ]);
    });

    it('再試行は retryBackoff から 2 倍ずつ間隔をあけ、topicResolver で DLQ トピックを決める', async () => {
      const dlqPublisher = createRecordingEventPublisher();
      const { subscriber, consumer } = setup({
        errorStrategy: 'DEAD_LETTER',
        dlq: {
          publisher: dlqPublisher,
          maxDeliveryAttempts: 3,
          retryBackoff: 100,
          topicResolver: (topic) => `dead.${topic}`,
        },
      });
      const attemptedAt: number[] = [];
      consumer.onMessage('test-topic', async () => {
        attemptedAt.push(Date.now() - 1_700_000_000_000);
        throw new Error('poison message');
      });
      consumer.start();

      await subscriber.send(createdMessage());
      await vi.advanceTimersByTimeAsync(300);
      await consumer.stop();

      expect(attemptedAt).toEqual([0, 100, 300]);
      expect(dlqPublisher.published.map((published) => published.topic)).toEqual([
        'dead.test-topic',
      ]);
    });

    it('リトライ内で成功すれば DLQ へは送らない', async () => {
      const dlqPublisher = createRecordingEventPublisher();
      const { subscriber, consumer } = setup({
        errorStrategy: 'DEAD_LETTER',
        dlq: { publisher: dlqPublisher, maxDeliveryAttempts: 3, retryBackoff: 0 },
      });
      let attempts = 0;
      consumer.onMessage('test-topic', async () => {
        // 2回目で成功する一時障害
        attempts++;
        if (attempts < 2) throw new Error('transient');
      });
      consumer.start();

      await subscriber.send(createdMessage());
      await vi.advanceTimersByTimeAsync(10);
      await consumer.stop();

      expect(attempts).toBe(2);
      expect(dlqPublisher.published).toEqual([]);
    });

    it('DLQ への publish 自体が失敗した場合はコミットしない', async () => {
      const dlqPublisher = createRecordingEventPublisher();
      const { subscriber, consumer, logs } = setup({
        errorStrategy: 'DEAD_LETTER',
        dlq: {
          publisher: {
            ...dlqPublisher,
            publish: async () => {
              throw new Error('broker unavailable');
            },
          },
          maxDeliveryAttempts: 2,
          retryBackoff: 0,
        },
      });
      let committed = false;
      consumer.onMessage('test-topic', async () => {
        throw new Error('poison message');
      });
      consumer.start();

      await subscriber.send(
        createdMessage({
          commit: async () => {
            committed = true;
          },
        }),
      );
      await vi.advanceTimersByTimeAsync(10);
      await consumer.stop();

      expect(committed).toBe(false);
      expect(logs.slice(-2)).toEqual([
        'error: Error processing message from topic=test-topic partition=0 offset=0: broker unavailable',
        'error: Failed to move message to DLQ; offset not committed, message will be redelivered (topic=test-topic partition=0 offset=0)',
      ]);
    });

    it('再試行の待機中に停止すると、コミットも DLQ への退避もしない', async () => {
      const dlqPublisher = createRecordingEventPublisher();
      const { subscriber, consumer } = setup({
        errorStrategy: 'DEAD_LETTER',
        dlq: { publisher: dlqPublisher, maxDeliveryAttempts: 3, retryBackoff: 60_000 },
      });
      let committed = false;
      consumer.onMessage('test-topic', async () => {
        throw new Error('poison message');
      });
      consumer.start();

      await subscriber.send(
        createdMessage({
          commit: async () => {
            committed = true;
          },
        }),
      );
      await vi.advanceTimersByTimeAsync(10);
      await consumer.stop();

      expect(committed).toBe(false);
      expect(dlqPublisher.published).toEqual([]);
    });
  });
});
