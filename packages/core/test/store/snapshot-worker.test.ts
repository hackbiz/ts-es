// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/SnapshotWorkerTest.kt
//
// 移植元の close() と CoroutineScope の注入のテストは移植しない(TS 版のワーカーは scope を持たず、
// stop() が実行中のポーリングの完了を待つ)
import {
  createInMemoryEventStore,
  createInMemorySnapshotRequestStore,
  createInMemorySnapshotStore,
} from '@ts-es/testing';
import { describe, expect, it, vi } from 'vitest';
import {
  Counter,
  CounterId,
  counterEventSerializer,
  createCounter,
  increment,
} from '../../../testing/fixtures/counter.ts';
import {
  alwaysSnapshotStrategy,
  createSnapshotAwareRepository,
  createSnapshotWorker,
  either,
  type SnapshotHandler,
  type SnapshotRequestStore,
  type SnapshotWorkerConfig,
  snapshotRequest,
} from '../../src/index.ts';

const setup = () => {
  const eventStore = createInMemoryEventStore(counterEventSerializer);
  const snapshotStore = createInMemorySnapshotStore();
  const snapshotRequestStore = createInMemorySnapshotRequestStore();
  const logs: string[] = [];
  const logger = {
    warn: (message: string) => logs.push(`warn: ${message}`),
    error: (message: string) => logs.push(`error: ${message}`),
  };
  const repository = createSnapshotAwareRepository({
    eventStore,
    serializer: counterEventSerializer,
    aggregate: Counter,
    snapshotStore,
    snapshotRequestStore,
    snapshotStrategy: alwaysSnapshotStrategy,
    logger,
  });

  const createWorker = (
    handlers: readonly SnapshotHandler[],
    config: Partial<SnapshotWorkerConfig> = {},
    requestStore: SnapshotRequestStore = snapshotRequestStore,
  ) =>
    createSnapshotWorker({
      snapshotRequestStore: requestStore,
      snapshotStore,
      handlers,
      config: { pollingInterval: 10, batchSize: 10, maxRetryCount: 3, ...config },
      logger,
    });

  return { snapshotStore, snapshotRequestStore, logs, repository, createWorker };
};

describe('createSnapshotWorker', () => {
  describe('processOnce', () => {
    it('ペンディングリクエストを処理してスナップショットを生成する', async () => {
      const { snapshotStore, snapshotRequestStore, repository, createWorker } = setup();
      const id = CounterId.generate();
      await either((raise) => repository.save(raise, createCounter(id, 42)));
      expect(snapshotRequestStore.size()).toBe(1);

      const processed = await createWorker([repository]).processOnce();

      expect(processed).toBe(1);
      expect(await snapshotStore.load(id, 'Counter')).toMatchObject({
        version: 1,
        state: { id, value: 42, version: 1 },
      });
      expect(snapshotRequestStore.findByAggregateId(id)?.status).toBe('PROCESSED');
    });

    it('ペンディングリクエストがない場合は 0 を返す', async () => {
      const { repository, createWorker } = setup();

      expect(await createWorker([repository]).processOnce()).toBe(0);
    });

    it('失敗したリクエストは PENDING のままリトライされ、上限超過で DEAD になる', async () => {
      const { snapshotRequestStore, logs, createWorker } = setup();
      // ハンドラーが無い集約タイプのリクエスト(常に失敗する)
      await snapshotRequestStore.save(
        snapshotRequest({
          aggregateId: CounterId.generate(),
          aggregateType: 'UnknownAggregate',
          aggregateVersion: 1,
        }),
      );
      const worker = createWorker([]);

      expect(await worker.processOnce()).toBe(0);

      // 1回の失敗ではリトライ対象として PENDING のまま
      expect(snapshotRequestStore.getAll()).toMatchObject([
        {
          status: 'PENDING',
          retryCount: 1,
          errorMessage: 'No SnapshotHandler registered for aggregate type: UnknownAggregate',
        },
      ]);
      expect(logs).toEqual([
        'warn: No SnapshotHandler registered for aggregate type: UnknownAggregate',
      ]);

      // maxRetryCount(3)を超えるまで失敗すると DEAD(自動リトライ停止)
      for (let i = 0; i < 3; i++) await worker.processOnce();
      expect(snapshotRequestStore.getAll()).toMatchObject([{ status: 'DEAD', retryCount: 4 }]);
    });

    it('スナップショットの生成に失敗したリクエストは失敗として記録する', async () => {
      const { snapshotRequestStore, logs, createWorker } = setup();
      const id = CounterId.generate();
      await snapshotRequestStore.save(
        snapshotRequest({ aggregateId: id, aggregateType: 'Counter', aggregateVersion: 1 }),
      );
      const failing: SnapshotHandler = {
        aggregateType: 'Counter',
        generateSnapshot: async () => {
          throw new Error('boom');
        },
      };

      expect(await createWorker([failing]).processOnce()).toBe(0);

      expect(snapshotRequestStore.findByAggregateId(id)).toMatchObject({
        status: 'PENDING',
        retryCount: 1,
        errorMessage: 'boom',
      });
      expect(logs).toEqual([`error: Failed to generate snapshot for Counter/${id}: boom`]);
    });

    it('存在しない集約のリクエストは PROCESSED にする(スナップショットは作らない)', async () => {
      const { snapshotStore, snapshotRequestStore, repository, createWorker } = setup();
      const id = CounterId.generate();
      await snapshotRequestStore.save(
        snapshotRequest({ aggregateId: id, aggregateType: 'Counter', aggregateVersion: 1 }),
      );

      expect(await createWorker([repository]).processOnce()).toBe(1);

      expect(snapshotStore.size()).toBe(0);
      expect(snapshotRequestStore.findByAggregateId(id)?.status).toBe('PROCESSED');
    });

    it('複数のリクエストをバッチ処理する', async () => {
      const { snapshotStore, repository, createWorker } = setup();
      await either((raise) => repository.save(raise, createCounter(CounterId.generate(), 10)));
      await either((raise) => repository.save(raise, createCounter(CounterId.generate(), 20)));

      expect(await createWorker([repository]).processOnce()).toBe(2);
      expect(snapshotStore.size()).toBe(2);
    });

    it('1回に取得するリクエストは batchSize 件まで', async () => {
      const { snapshotRequestStore, repository, createWorker } = setup();
      for (let i = 0; i < 3; i++) {
        await either((raise) => repository.save(raise, createCounter(CounterId.generate(), i)));
      }

      expect(await createWorker([repository], { batchSize: 2 }).processOnce()).toBe(2);
      expect(await snapshotRequestStore.findPending()).toHaveLength(1);
    });

    it('最新の集約状態でスナップショットを生成する', async () => {
      const { snapshotStore, repository, createWorker } = setup();
      const id = CounterId.generate();
      const created = createCounter(id, 10);
      await either((raise) => repository.save(raise, created));
      await either((raise) => repository.save(raise, increment(created.aggregate, 5)));

      // 最新のリクエストのみ存在する
      expect(await createWorker([repository]).processOnce()).toBe(1);

      expect(await snapshotStore.load(id, 'Counter')).toMatchObject({
        version: 2,
        state: { value: 15 },
      });
    });
  });

  describe('start / stop', () => {
    it('ポーリングを開始・停止できる', async () => {
      const { snapshotStore, repository, createWorker } = setup();
      const id = CounterId.generate();
      await either((raise) => repository.save(raise, createCounter(id, 99)));
      const worker = createWorker([repository]);
      expect(worker.isRunning).toBe(false);

      worker.start();
      expect(worker.isRunning).toBe(true);

      // ワーカーがリクエストを処理するのを待つ
      await vi.waitFor(async () =>
        expect(await snapshotStore.load(id, 'Counter')).toMatchObject({ state: { value: 99 } }),
      );

      await worker.stop();
      expect(worker.isRunning).toBe(false);
    });

    it('stop は実行中のポーリングの完了を待つ', async () => {
      const { snapshotRequestStore, createWorker } = setup();
      const finished: string[] = [];
      let release = () => {};
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slowStore: SnapshotRequestStore = {
        ...snapshotRequestStore,
        findPending: async () => {
          await blocked;
          finished.push('findPending');
          return [];
        },
      };
      const worker = createWorker([], {}, slowStore);

      worker.start();
      const stopped = worker.stop().then(() => finished.push('stop'));
      release();
      await stopped;

      expect(finished).toEqual(['findPending', 'stop']);
    });

    it('二重に start しても警告を出すだけ', async () => {
      const { logs, createWorker } = setup();
      const worker = createWorker([]);

      worker.start();
      worker.start();
      await worker.stop();

      expect(logs).toEqual(['warn: SnapshotWorker is already running']);
    });

    it('開始していないワーカーの stop は何もしない', async () => {
      const { createWorker } = setup();

      await expect(createWorker([]).stop()).resolves.toBeUndefined();
    });

    it('ポーリングで例外が起きてもログを出して続行する', async () => {
      const { snapshotRequestStore, logs, createWorker } = setup();
      let calls = 0;
      const flakyStore: SnapshotRequestStore = {
        ...snapshotRequestStore,
        findPending: async () => {
          calls++;
          if (calls === 1) throw new Error('connection lost');
          return [];
        },
      };
      const worker = createWorker([], {}, flakyStore);

      worker.start();
      await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
      await worker.stop();

      expect(logs).toEqual(['error: Error in snapshot worker polling: connection lost']);
    });

    it('cleanupInterval ごとに保持期間を過ぎた処理済みリクエストを削除する', async () => {
      const { snapshotRequestStore, repository, createWorker } = setup();
      await either((raise) => repository.save(raise, createCounter(CounterId.generate(), 1)));
      const worker = createWorker([repository], { cleanupInterval: 10, retentionPeriod: 0 });

      worker.start();
      await vi.waitFor(() => expect(snapshotRequestStore.size()).toBe(0));
      await worker.stop();
    });
  });
});
