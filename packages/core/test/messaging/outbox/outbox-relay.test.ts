// 移植元:
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/messaging/outbox/OutboxRelayRetryTest.kt
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/messaging/outbox/EmbeddedOutboxRelayTest.kt
//
// 移植元の close() と CoroutineScope の注入のテストは、外部の AbortSignal のテストに置き換えた
import { createInMemoryOutboxStore } from '@ts-es/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createOutboxRelay,
  type EventPublisher,
  type OutboxRelayConfig,
  type OutboxStore,
  outboxEntry,
} from '../../../src/index.ts';

/** eventType 単位で失敗を注入できる Publisher */
const failingPublisher = () => {
  const published: string[] = [];
  const failFor = new Set<string>();
  const publisher: EventPublisher = {
    publish: async (_topic, _key, _payload, headers = {}) => {
      const eventType = headers.eventType ?? '';
      if (failFor.has(eventType)) throw new Error(`injected failure for ${eventType}`);
      published.push(eventType);
    },
    publishBatch: async () => {
      throw new Error('not used');
    },
    close: async () => {},
  };
  return { publisher, published, failFor };
};

const entry = (aggregateId: string, eventType: string) =>
  outboxEntry({
    aggregateId,
    aggregateType: 'Counter',
    eventType,
    payload: new Uint8Array(),
    metadata: new Uint8Array(),
    topic: 'test-topic',
    partitionKey: aggregateId,
  });

const setup = (config: Partial<OutboxRelayConfig> = {}, signal?: AbortSignal) => {
  const store = createInMemoryOutboxStore();
  const { publisher, published, failFor } = failingPublisher();
  const logs: string[] = [];
  const relay = createOutboxRelay({
    outboxStore: store,
    eventPublisher: publisher,
    // テストでは即時リトライさせる(バックオフ待ちを排除)
    config: { maxRetryCount: 2, retryBackoff: 0, ...config },
    logger: {
      warn: (message) => logs.push(`warn: ${message}`),
      error: (message) => logs.push(`error: ${message}`),
    },
    ...(signal !== undefined && { signal }),
  });
  return { store, relay, published, failFor, logs };
};

describe('createOutboxRelay', () => {
  describe('processOnce', () => {
    it('ペンディングのエントリを publish して処理済みにする', async () => {
      const { store, relay, published } = setup();
      await store.saveAll([entry('agg-1', 'Event1'), entry('agg-2', 'Event2')]);

      expect(await relay.processOnce()).toBe(2);

      expect(published).toEqual(['Event1', 'Event2']);
      expect(store.all().map((stored) => stored.status)).toEqual(['PROCESSED', 'PROCESSED']);
      expect(store.all()[0]?.processedAt).toBeInstanceOf(Date);
    });

    it('トピック・パーティションキー・ペイロードとヘッダー(メタデータは base64)を publish する', async () => {
      const store = createInMemoryOutboxStore();
      const calls: unknown[] = [];
      const relay = createOutboxRelay({
        outboxStore: store,
        eventPublisher: {
          publish: async (topic, key, payload, headers) => {
            calls.push({ topic, key, payload, headers });
          },
          publishBatch: async () => {},
          close: async () => {},
        },
      });
      await store.save(
        outboxEntry({
          aggregateId: 'agg-1',
          aggregateType: 'Counter',
          eventType: 'CounterCreated',
          payload: new TextEncoder().encode('{"initialValue":1}'),
          metadata: new TextEncoder().encode('{"m":1}'),
          topic: 'events.counter',
          partitionKey: 'key-1',
        }),
      );

      await relay.processOnce();

      expect(calls).toEqual([
        {
          topic: 'events.counter',
          key: 'key-1',
          payload: new TextEncoder().encode('{"initialValue":1}'),
          headers: {
            eventType: 'CounterCreated',
            aggregateType: 'Counter',
            aggregateId: 'agg-1',
            metadata: Buffer.from('{"m":1}').toString('base64'),
          },
        },
      ]);
    });

    it('ペンディングのエントリが無ければ 0 を返す', async () => {
      const { relay } = setup();

      expect(await relay.processOnce()).toBe(0);
    });

    it('1回に取得するエントリは batchSize 件まで', async () => {
      const { store, relay, published } = setup({ batchSize: 2 });
      await store.saveAll([entry('a', 'E1'), entry('b', 'E2'), entry('c', 'E3')]);

      expect(await relay.processOnce()).toBe(2);
      expect(published).toEqual(['E1', 'E2']);
    });
  });

  describe('リトライ', () => {
    it('一時障害1回では配信が恒久停止せず、次のポーリングで再配信される', async () => {
      const { store, relay, published, failFor, logs } = setup();
      await store.save(entry('agg-1', 'Event1'));
      failFor.add('Event1');

      expect(await relay.processOnce()).toBe(0);
      expect(store.all()).toMatchObject([
        { status: 'PENDING', retryCount: 1, errorMessage: 'injected failure for Event1' },
      ]);
      expect(logs).toEqual([
        `error: Failed to process outbox entry (will retry): ${store.all()[0]?.id} - injected failure for Event1`,
      ]);

      failFor.clear();
      expect(await relay.processOnce()).toBe(1);
      expect(published).toEqual(['Event1']);
      expect(store.all()).toMatchObject([{ status: 'PROCESSED' }]);
    });

    it('maxRetryCount 超過で DEAD に遷移し、同一集約の後続が解放される', async () => {
      const { store, relay, published, failFor, logs } = setup();
      await store.saveAll([entry('agg-1', 'Poison'), entry('agg-1', 'Event2')]);
      failFor.add('Poison');

      // maxRetryCount=2 なので3回目の失敗で DEAD。それまで後続はブロックされる
      expect(await relay.processOnce()).toBe(0);
      expect(await relay.processOnce()).toBe(0);
      expect(published).toEqual([]);

      // Poison が DEAD になり Event2 が解放・配信される
      expect(await relay.processOnce()).toBe(1);
      expect(store.all().map((stored) => stored.status)).toEqual(['DEAD', 'PROCESSED']);
      expect(published).toEqual(['Event2']);
      expect(logs.at(-1)).toBe(
        `warn: Outbox entry moved to DEAD after 3 retries (delivery order for aggregate agg-1 is no longer guaranteed): ${store.all()[0]?.id} (Poison) - injected failure for Poison`,
      );
    });
  });

  describe('同一集約の順序保証', () => {
    it('同一集約の2番目が失敗したら、3番目はその回で送信されない', async () => {
      const { store, relay, published, failFor } = setup();
      await store.saveAll([
        entry('agg-1', 'Event1'),
        entry('agg-1', 'Event2'),
        entry('agg-1', 'Event3'),
      ]);
      failFor.add('Event2');

      expect(await relay.processOnce()).toBe(1);
      expect(published).toEqual(['Event1']);

      failFor.clear();
      expect(await relay.processOnce()).toBe(2);
      expect(published).toEqual(['Event1', 'Event2', 'Event3']);
    });

    it('ある集約の失敗は別の集約の配信をブロックしない', async () => {
      const { store, relay, published, failFor } = setup();
      await store.saveAll([entry('agg-1', 'Blocked'), entry('agg-2', 'Free')]);
      failFor.add('Blocked');

      expect(await relay.processOnce()).toBe(1);
      expect(published).toEqual(['Free']);
    });
  });

  describe('バックオフ', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: new Date('2024-01-01T00:00:00Z') });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('nextRetryAt が未来の間はその集約をスキップする', async () => {
      const { store, relay, published, failFor } = setup({
        maxRetryCount: 5,
        retryBackoff: 60 * 60 * 1000,
      });
      await store.save(entry('agg-1', 'Event1'));
      failFor.add('Event1');
      expect(await relay.processOnce()).toBe(0);

      failFor.clear();
      // バックオフ中(nextRetryAt = 1時間後)なので再試行されない
      expect(await relay.processOnce()).toBe(0);
      expect(published).toEqual([]);

      vi.setSystemTime(new Date('2024-01-01T01:00:00Z'));
      expect(await relay.processOnce()).toBe(1);
    });

    it('バックオフは retryCount ごとに2倍になり、retryBackoffMax で頭打ちになる', async () => {
      const { store, relay, failFor } = setup({
        maxRetryCount: 10,
        retryBackoff: 1000,
        retryBackoffMax: 3000,
      });
      await store.save(entry('agg-1', 'Event1'));
      failFor.add('Event1');
      const nextRetryDelays: number[] = [];

      for (let i = 0; i < 3; i++) {
        await relay.processOnce();
        const nextRetryAt = store.all()[0]?.nextRetryAt?.getTime() ?? 0;
        nextRetryDelays.push(nextRetryAt - Date.now());
        vi.setSystemTime(nextRetryAt);
      }

      expect(nextRetryDelays).toEqual([1000, 2000, 3000]);
    });
  });

  describe('クレーム', () => {
    it('instanceId と claimLease でエントリをクレームする', async () => {
      const store = createInMemoryOutboxStore();
      const claims: unknown[] = [];
      const recordingStore: OutboxStore = {
        ...store,
        claimPending: async (instanceId, limit, leaseUntil, now) => {
          claims.push({ instanceId, limit, lease: leaseUntil.getTime() - now.getTime() });
          return store.claimPending(instanceId, limit, leaseUntil, now);
        },
      };
      const { publisher } = failingPublisher();
      const relay = createOutboxRelay({
        outboxStore: recordingStore,
        eventPublisher: publisher,
        config: { instanceId: 'relay-A', batchSize: 7, claimLease: 5000 },
      });

      await relay.processOnce();

      expect(claims).toEqual([{ instanceId: 'relay-A', limit: 7, lease: 5000 }]);
    });

    it('instanceId の既定値はインスタンスごとに一意', async () => {
      const instanceIds = new Set<string>();
      for (let i = 0; i < 2; i++) {
        const store = createInMemoryOutboxStore();
        const { publisher } = failingPublisher();
        await store.save(entry('agg-1', 'Event1'));
        await createOutboxRelay({ outboxStore: store, eventPublisher: publisher }).processOnce();
        instanceIds.add(store.all()[0]?.claimedBy ?? '');
      }

      expect(instanceIds.size).toBe(2);
    });
  });

  describe('start / stop', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('pollingInterval ごとにポーリングし、stop で止まる', async () => {
      const { store, relay, published } = setup({ pollingInterval: 100 });

      relay.start();
      expect(relay.isRunning).toBe(true);
      await store.save(entry('agg-1', 'Event1'));
      await vi.advanceTimersByTimeAsync(100);
      expect(published).toEqual(['Event1']);

      await relay.stop();
      expect(relay.isRunning).toBe(false);
      await store.save(entry('agg-1', 'Event2'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(published).toEqual(['Event1']);
    });

    it('stop は処理中のバッチの完了を待つ', async () => {
      const store = createInMemoryOutboxStore();
      const release = Promise.withResolvers<void>();
      const published: string[] = [];
      const relay = createOutboxRelay({
        outboxStore: store,
        eventPublisher: {
          publish: async (_topic, key) => {
            await release.promise;
            published.push(key);
          },
          publishBatch: async () => {},
          close: async () => {},
        },
      });
      await store.save(entry('agg-1', 'Event1'));
      relay.start();
      await vi.advanceTimersByTimeAsync(0);

      let stopped = false;
      const stopping = relay.stop().then(() => {
        stopped = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(false);

      release.resolve();
      await stopping;
      expect(published).toEqual(['agg-1']);
      expect(store.all()).toMatchObject([{ status: 'PROCESSED' }]);
    });

    it('二重に start すると警告を出して無視する', async () => {
      const { relay, logs } = setup();

      relay.start();
      relay.start();
      await relay.stop();

      expect(logs).toEqual(['warn: OutboxRelay is already running']);
    });

    it('外部の signal を abort すると停止し、stop は外部の signal を abort しない', async () => {
      const controller = new AbortController();
      const { store, relay, published } = setup({ pollingInterval: 100 }, controller.signal);

      relay.start();
      await relay.stop();
      expect(controller.signal.aborted).toBe(false);

      relay.start();
      controller.abort();
      expect(relay.isRunning).toBe(false);
      await relay.stop();

      // abort 済みの signal では再開しない
      relay.start();
      await store.save(entry('agg-1', 'Event1'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(relay.isRunning).toBe(false);
      expect(published).toEqual([]);
    });

    it('ポーリングで例外が起きてもログを出して続行する', async () => {
      const store = createInMemoryOutboxStore();
      let calls = 0;
      const logs: string[] = [];
      const relay = createOutboxRelay({
        outboxStore: {
          ...store,
          claimPending: async (...args) => {
            calls++;
            if (calls === 1) throw new Error('connection lost');
            return store.claimPending(...args);
          },
        },
        eventPublisher: failingPublisher().publisher,
        config: { pollingInterval: 100 },
        logger: { warn: () => {}, error: (message) => logs.push(message) },
      });

      relay.start();
      await vi.advanceTimersByTimeAsync(100);
      await relay.stop();

      expect(calls).toBe(2);
      expect(logs).toEqual(['Error in outbox relay polling: connection lost']);
    });

    it('cleanupInterval ごとに保持期間を過ぎた処理済みエントリを削除する', async () => {
      const { store, relay } = setup({ cleanupInterval: 1000, retentionPeriod: 500 });
      await store.save(entry('agg-1', 'Event1'));

      relay.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.all()).toMatchObject([{ status: 'PROCESSED' }]);

      // 処理から 1000ms 後のクリーンアップで保持期間(500ms)を過ぎている
      await vi.advanceTimersByTimeAsync(1000);
      await relay.stop();
      expect(store.all()).toEqual([]);
    });
  });
});
