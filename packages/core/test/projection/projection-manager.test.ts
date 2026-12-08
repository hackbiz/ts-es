// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/projection/ProjectionManagerTest.kt
//
// 追跡(startTracking)のテストは、移植元の delay(200) の代わりにフェイクタイマーで時間を進める。
// close() と CoroutineScope の注入のテストは、外部の AbortSignal のテストに置き換えた
import { createInMemoryEventStore, createInMemoryProjectionCheckpoint } from '@ts-es/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Counter,
  type CounterEvent,
  CounterId,
  counterEventSerializer,
  createCounter,
  increment,
} from '../../../testing/fixtures/counter.ts';
import {
  type Awe,
  createProjectionManager,
  defineStoredEventProjector,
  type EventStore,
  either,
  eventEnvelope,
  expectedVersion,
  type ProjectionCheckpoint,
  type ProjectionManagerConfig,
  type StoredEvent,
  type StoredEventProjector,
} from '../../src/index.ts';

/** 投影したイベントと reset の呼び出しを記録する StoredEventProjector(移植元の RecordingStoredEventProjector) */
const recordingProjector = (projectorId: string, handledEventTypes?: readonly string[]) => {
  const projected: StoredEvent[] = [];
  let resetCount = 0;
  const projector = defineStoredEventProjector({
    projectorId,
    handledEventTypes: handledEventTypes ?? [],
    // handledEventTypes を指定しなければすべてのイベントを処理する
    ...(handledEventTypes === undefined && { canHandle: () => true }),
    project: async (event) => {
      projected.push(event);
    },
    reset: async () => {
      resetCount++;
      projected.length = 0;
    },
  });
  return {
    projector,
    get projected(): readonly StoredEvent[] {
      return projected;
    },
    get resetCount() {
      return resetCount;
    },
  };
};

const append = async (eventStore: EventStore, awe: Awe<Counter, CounterEvent>) => {
  const result = await either((raise) =>
    eventStore.append(
      raise,
      awe.aggregate.id,
      'Counter',
      awe.events.map((payload) =>
        eventEnvelope({ payload, aggregateId: awe.aggregate.id, aggregateType: 'Counter' }),
      ),
      expectedVersion(awe),
    ),
  );
  if (!result.ok) throw new Error('append に失敗しました');
};

const setup = () => {
  const eventStore = createInMemoryEventStore(counterEventSerializer);
  const checkpoint = createInMemoryProjectionCheckpoint();
  const logs: string[] = [];

  /** それぞれ別の集約の CounterCreated を count 件保存する(globalPosition は続き番号) */
  const seedCreatedEvents = async (count: number) => {
    for (let i = 0; i < count; i++)
      await append(eventStore, createCounter(CounterId.generate(), i));
  };

  const createManager = (
    projectors: readonly StoredEventProjector[],
    options: {
      config?: Partial<ProjectionManagerConfig>;
      signal?: AbortSignal;
      checkpoint?: ProjectionCheckpoint;
    } = {},
  ) =>
    createProjectionManager({
      eventStore,
      checkpoint: options.checkpoint ?? checkpoint,
      projectors,
      config: { pollingInterval: 30, ...options.config },
      logger: {
        warn: (message) => logs.push(`warn: ${message}`),
        error: (message) => logs.push(`error: ${message}`),
      },
      ...(options.signal !== undefined && { signal: options.signal }),
    });

  return { eventStore, checkpoint, logs, seedCreatedEvents, createManager };
};

describe('createProjectionManager', () => {
  describe('catchUp', () => {
    it('チェックポイントが無い場合は最初から全イベントを処理する', async () => {
      const { checkpoint, seedCreatedEvents, createManager } = setup();
      const recording = recordingProjector('p');
      const manager = createManager([recording.projector]);
      await seedCreatedEvents(3);

      await manager.catchUp('p');

      expect(recording.projected).toHaveLength(3);
      expect(await checkpoint.getLastProcessedPosition('p')).toBe(3);
    });

    it('チェックポイント以降のイベントのみ処理する', async () => {
      const { checkpoint, seedCreatedEvents, createManager } = setup();
      const recording = recordingProjector('p');
      const manager = createManager([recording.projector]);
      await seedCreatedEvents(3);
      await checkpoint.saveCheckpoint('p', 1); // position 1 まで処理済み

      await manager.catchUp('p');

      expect(recording.projected.map((event) => event.globalPosition)).toEqual([2, 3]);
      expect(await checkpoint.getLastProcessedPosition('p')).toBe(3);
    });

    it('処理対象のイベントが無い場合は何も投影しない', async () => {
      const { createManager } = setup();
      const recording = recordingProjector('p');

      await createManager([recording.projector]).catchUp('p');

      expect(recording.projected).toEqual([]);
    });

    it('batchSize ごとに読み進めて全イベントを処理する', async () => {
      const { checkpoint, seedCreatedEvents, createManager } = setup();
      const recording = recordingProjector('p');
      const manager = createManager([recording.projector], { config: { batchSize: 2 } });
      await seedCreatedEvents(5);

      await manager.catchUp('p');

      expect(recording.projected.map((event) => event.globalPosition)).toEqual([1, 2, 3, 4, 5]);
      expect(await checkpoint.getLastProcessedPosition('p')).toBe(5);
    });

    it('存在しない Projector ID の場合は例外を投げる', async () => {
      const { createManager } = setup();

      await expect(createManager([]).catchUp('unknown')).rejects.toThrow(
        'Projector not found: unknown',
      );
    });
  });

  describe('catchUpAll', () => {
    it('登録されたすべての Projector をキャッチアップする', async () => {
      const { seedCreatedEvents, createManager } = setup();
      const p1 = recordingProjector('p1');
      const p2 = recordingProjector('p2');
      const manager = createManager([p1.projector, p2.projector]);
      await seedCreatedEvents(3);

      await manager.catchUpAll();

      expect(p1.projected).toHaveLength(3);
      expect(p2.projected).toHaveLength(3);
    });
  });

  describe('rebuild', () => {
    it('reset を呼び、チェックポイントを削除し、最初から再構築する', async () => {
      const { checkpoint, seedCreatedEvents, createManager } = setup();
      const recording = recordingProjector('p');
      const manager = createManager([recording.projector]);
      await seedCreatedEvents(3);
      await manager.catchUp('p');
      expect(recording.projected).toHaveLength(3);
      expect(recording.resetCount).toBe(0);

      await manager.rebuild('p');

      expect(recording.resetCount).toBe(1);
      expect(recording.projected).toHaveLength(3); // reset 後に再投影される
      expect(await checkpoint.getLastProcessedPosition('p')).toBe(3);
    });

    it('fromPosition を指定すると途中から再構築する', async () => {
      const { seedCreatedEvents, createManager } = setup();
      const recording = recordingProjector('p');
      const manager = createManager([recording.projector]);
      await seedCreatedEvents(3);

      await manager.rebuild('p', 1);

      expect(recording.projected.map((event) => event.globalPosition)).toEqual([2, 3]);
    });

    it('存在しない Projector ID の場合は例外を投げる', async () => {
      const { createManager } = setup();

      await expect(createManager([]).rebuild('unknown')).rejects.toThrow(
        'Projector not found: unknown',
      );
    });
  });

  describe('canHandle によるフィルタ', () => {
    it('handledEventTypes に合致するイベントのみ投影するが、ポジションは全イベント分進む', async () => {
      const { eventStore, checkpoint, createManager } = setup();
      const created = createCounter(CounterId.generate(), 0); // CounterCreated (pos 1)
      await append(eventStore, created);
      const inc1 = increment(created.aggregate); // CounterIncremented (pos 2)
      await append(eventStore, inc1);
      await append(eventStore, increment(inc1.aggregate)); // CounterIncremented (pos 3)
      const recording = recordingProjector('inc-only', ['CounterIncremented']);

      await createManager([recording.projector]).catchUp('inc-only');

      expect(recording.projected.map((event) => event.eventType)).toEqual([
        'CounterIncremented',
        'CounterIncremented',
      ]);
      expect(await checkpoint.getLastProcessedPosition('inc-only')).toBe(3);
    });
  });

  describe('checkpointInterval', () => {
    it('checkpointInterval ごとに途中のチェックポイントを保存する', async () => {
      const { checkpoint, seedCreatedEvents, createManager } = setup();
      // 3件目の投影で失敗する Projector
      let count = 0;
      const failing = defineStoredEventProjector({
        projectorId: 'failing',
        handledEventTypes: [],
        canHandle: () => true,
        project: async () => {
          count++;
          if (count === 3) throw new Error('boom');
        },
      });
      const manager = createManager([failing], {
        config: { batchSize: 100, checkpointInterval: 2 },
      });
      await seedCreatedEvents(5);

      await expect(manager.catchUp('failing')).rejects.toThrow('boom');

      // 2件処理した時点(checkpointInterval=2)のチェックポイントが残る
      expect(await checkpoint.getLastProcessedPosition('failing')).toBe(2);
    });
  });

  describe('startTracking / stopTracking', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const isTracking = async (manager: ReturnType<ReturnType<typeof setup>['createManager']>) =>
      Object.fromEntries(
        (await manager.getProjectionStatus()).map((status) => [
          status.projectorId,
          status.isTracking,
        ]),
      );

    it('バックグラウンドで新規イベントを取り込み、停止できる', async () => {
      const { seedCreatedEvents, createManager } = setup();
      const recording = recordingProjector('tracker');
      const manager = createManager([recording.projector]);
      await seedCreatedEvents(2);

      manager.startTracking('tracker');
      expect(await isTracking(manager)).toEqual({ tracker: true });

      await vi.advanceTimersByTimeAsync(0);
      expect(recording.projected).toHaveLength(2);

      // 追跡中に新規イベントが到着しても取り込まれる(pollingInterval = 30)
      await seedCreatedEvents(1);
      await vi.advanceTimersByTimeAsync(30);
      expect(recording.projected).toHaveLength(3);

      await manager.stopTracking('tracker');
      expect(await isTracking(manager)).toEqual({ tracker: false });
      await seedCreatedEvents(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(recording.projected).toHaveLength(3);
    });

    it('stopAllTracking ですべての追跡を停止する', async () => {
      const { createManager } = setup();
      const manager = createManager([
        recordingProjector('p1').projector,
        recordingProjector('p2').projector,
      ]);

      manager.startAllTracking();
      expect(await isTracking(manager)).toEqual({ p1: true, p2: true });

      await manager.stopAllTracking();
      expect(await isTracking(manager)).toEqual({ p1: false, p2: false });
    });

    it('stopTracking は処理中のバッチの完了を待つ', async () => {
      const { checkpoint, seedCreatedEvents, createManager } = setup();
      const release = Promise.withResolvers<void>();
      const blocking = defineStoredEventProjector({
        projectorId: 'p',
        handledEventTypes: ['CounterCreated'],
        project: () => release.promise,
      });
      const manager = createManager([blocking]);
      await seedCreatedEvents(1);
      manager.startTracking('p');
      await vi.advanceTimersByTimeAsync(0);

      let stopped = false;
      const stopping = manager.stopTracking('p').then(() => {
        stopped = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(false);

      release.resolve();
      await stopping;
      expect(await checkpoint.getLastProcessedPosition('p')).toBe(1);
    });

    it('追跡中の Projector を再び追跡しようとすると警告を出して無視する', async () => {
      const { logs, createManager } = setup();
      const manager = createManager([recordingProjector('p').projector]);

      manager.startTracking('p');
      manager.startTracking('p');
      await manager.stopAllTracking();

      expect(logs).toEqual(['warn: Projector p is already being tracked']);
    });

    it('存在しない Projector ID の追跡は例外を投げる', () => {
      const { createManager } = setup();

      expect(() => createManager([]).startTracking('unknown')).toThrow(
        'Projector not found: unknown',
      );
    });

    it('追跡中のエラーはログに出し、1 秒待ってから再試行する', async () => {
      const { checkpoint, logs, seedCreatedEvents, createManager } = setup();
      let calls = 0;
      const flaky: ProjectionCheckpoint = {
        ...checkpoint,
        getLastProcessedPosition: async (projectorId) => {
          calls++;
          if (calls === 1) throw new Error('connection lost');
          return checkpoint.getLastProcessedPosition(projectorId);
        },
      };
      const recording = recordingProjector('p');
      const manager = createManager([recording.projector], { checkpoint: flaky });
      await seedCreatedEvents(1);

      manager.startTracking('p');
      await vi.advanceTimersByTimeAsync(999);
      expect(recording.projected).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(recording.projected).toHaveLength(1);
      await manager.stopAllTracking();

      expect(logs).toEqual(['error: Error tracking projector p: connection lost']);
    });

    it('外部の signal を abort すると追跡が止まり、以降は追跡を再開しない', async () => {
      const controller = new AbortController();
      const { seedCreatedEvents, createManager } = setup();
      const recording = recordingProjector('p');
      const manager = createManager([recording.projector], { signal: controller.signal });
      await seedCreatedEvents(2);
      manager.startTracking('p');
      await vi.advanceTimersByTimeAsync(0);
      expect(recording.projected).toHaveLength(2);

      // stopAllTracking は外部の signal を abort しない
      await manager.stopAllTracking();
      expect(controller.signal.aborted).toBe(false);

      manager.startTracking('p');
      controller.abort();
      expect(await isTracking(manager)).toEqual({ p: false });
      await manager.stopAllTracking();

      await seedCreatedEvents(1);
      manager.startTracking('p');
      await vi.advanceTimersByTimeAsync(100);
      expect(recording.projected).toHaveLength(2);
    });
  });

  describe('getProjectionStatus', () => {
    it('各 Projector の lastPosition と isTracking を返す', async () => {
      const { seedCreatedEvents, createManager } = setup();
      const manager = createManager([
        recordingProjector('p1').projector,
        recordingProjector('p2').projector,
      ]);
      await seedCreatedEvents(3);

      await manager.catchUp('p1');

      expect(await manager.getProjectionStatus()).toEqual([
        { projectorId: 'p1', lastPosition: 3, isTracking: false },
        { projectorId: 'p2', lastPosition: 0, isTracking: false },
      ]);
    });
  });
});
