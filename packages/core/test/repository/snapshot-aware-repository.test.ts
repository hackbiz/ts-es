// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/SnapshotAwareRepositoryTest.kt
//
// 移植元はリポジトリにスナップショットシリアライザも渡すが、null チェックにしか使っていないため
// TS 版は受け取らない(シリアライズはスナップショットストアの責務)。破損したスナップショットの
// テストは、読み込みで例外を投げるストアだけで再現する
import {
  createInMemoryEventStore,
  createInMemorySnapshotRequestStore,
  createInMemorySnapshotStore,
} from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  Counter,
  CounterId,
  counterEventSerializer,
  createCounter,
  increment,
} from '../../../testing/fixtures/counter.ts';
import {
  type AggregateSnapshot,
  type Awe,
  aggregateSnapshot,
  alwaysSnapshotStrategy,
  createSnapshotAwareRepository,
  type DomainEvent,
  type EventSerializer,
  type EventStore,
  type EventStoreError,
  either,
  eventEnvelope,
  expectedVersion,
  neverSnapshotStrategy,
  type Raise,
  type SnapshotRequestStore,
  type SnapshotStore,
  type SnapshotStrategy,
} from '../../src/index.ts';

type Options = {
  readonly strategy?: SnapshotStrategy;
  readonly snapshotStore?: SnapshotStore | null;
  readonly snapshotRequestStore?: SnapshotRequestStore;
  readonly serializer?: EventSerializer;
};

const setup = (options: Options = {}) => {
  const eventStore = createInMemoryEventStore(counterEventSerializer);
  const snapshotStore = createInMemorySnapshotStore();
  const snapshotRequestStore = createInMemorySnapshotRequestStore();
  const logs: string[] = [];
  const selectedSnapshotStore =
    options.snapshotStore === null ? undefined : (options.snapshotStore ?? snapshotStore);

  const repository = createSnapshotAwareRepository({
    eventStore,
    serializer: options.serializer ?? counterEventSerializer,
    aggregate: Counter,
    ...(selectedSnapshotStore !== undefined && { snapshotStore: selectedSnapshotStore }),
    snapshotRequestStore: options.snapshotRequestStore ?? snapshotRequestStore,
    snapshotStrategy: options.strategy ?? neverSnapshotStrategy,
    logger: {
      warn: (message) => logs.push(`warn: ${message}`),
      error: (message) => logs.push(`error: ${message}`),
    },
  });

  return { eventStore, snapshotStore, snapshotRequestStore, logs, repository };
};

/** リポジトリを経由せず、イベントストアに直接イベントを保存する */
const appendDirectly = async (eventStore: EventStore, awe: Awe<Counter, DomainEvent>) => {
  const aggregateId = awe.aggregate.id;
  const result = await either((raise) =>
    eventStore.append(
      raise,
      aggregateId,
      'Counter',
      awe.events.map((payload) =>
        eventEnvelope({ payload, aggregateId, aggregateType: 'Counter' }),
      ),
      expectedVersion(awe),
    ),
  );
  expect(result.ok).toBe(true);
};

/** EventStoreError が起きないことを検証して値を取り出す(移植元の expectNoEventStoreError) */
const expectNoEventStoreError = async <A>(
  block: (raise: Raise<EventStoreError>) => Promise<A>,
): Promise<A> => {
  const result = await either(block);
  if (!result.ok) expect.fail(`EventStoreError が発生しました: ${JSON.stringify(result.error)}`);
  return result.value;
};

const counterSnapshot = (id: CounterId, version: number, value: number) =>
  aggregateSnapshot({
    aggregateId: id,
    aggregateType: 'Counter',
    version,
    state: { id, value, version },
  });

/** 読み込みで例外を投げる、破損したスナップショットストア */
const corruptedSnapshotStore: SnapshotStore = {
  save: async () => {},
  load: async () => {
    throw new Error('Corrupted snapshot data');
  },
  loadVersion: async () => {
    throw new Error('Corrupted snapshot data');
  },
  delete: async () => {},
  deleteOlderThan: async () => {},
};

describe('createSnapshotAwareRepository', () => {
  describe('findById(スナップショットなし)', () => {
    it('全イベントから集約を復元する', async () => {
      const { eventStore, repository } = setup();
      const id = CounterId.generate();
      const created = createCounter(id, 10);
      await appendDirectly(eventStore, created);
      await appendDirectly(eventStore, increment(created.aggregate, 5));

      const loaded = await expectNoEventStoreError((raise) => repository.findById(raise, id));

      expect(loaded).toEqual({ id, value: 15, version: 2 });
    });

    it('イベントもスナップショットも無ければ undefined を返す', async () => {
      const { repository } = setup();

      const loaded = await expectNoEventStoreError((raise) =>
        repository.findById(raise, CounterId.generate()),
      );

      expect(loaded).toBeUndefined();
    });
  });

  describe('findById(スナップショットあり)', () => {
    it('スナップショットから集約を復元する', async () => {
      const { snapshotStore, repository } = setup();
      const id = CounterId.generate();
      await snapshotStore.save(counterSnapshot(id, 10, 100));

      const loaded = await expectNoEventStoreError((raise) => repository.findById(raise, id));

      expect(loaded).toEqual({ id, value: 100, version: 10 });
    });

    it('スナップショット以降のイベントのみを読み込んで復元する', async () => {
      const { eventStore, snapshotStore, repository } = setup();
      const id = CounterId.generate();
      // バージョン5までのイベントを保存(0 で作成し、1 ずつ 4 回加算)
      let awe = createCounter(id, 0);
      await appendDirectly(eventStore, awe);
      for (let i = 0; i < 4; i++) {
        awe = increment(awe.aggregate, 1);
        await appendDirectly(eventStore, awe);
      }
      // バージョン3のスナップショット
      await snapshotStore.save(counterSnapshot(id, 3, 2));

      const loaded = await expectNoEventStoreError((raise) => repository.findById(raise, id));

      // スナップショット(value=2) + バージョン 4, 5 のイベント(+1 ずつ) = 4
      expect(loaded).toEqual({ id, value: 4, version: 5 });
    });
  });

  describe('save', () => {
    it('イベントを保存し、保存結果を返す', async () => {
      const { eventStore, repository } = setup();
      const id = CounterId.generate();

      const result = await either((raise) => repository.save(raise, createCounter(id, 10)));

      expect(result).toMatchObject({ ok: true, value: { newVersion: 1 } });
      const [stored] = await eventStore.findByAggregateId(id);
      expect(stored).toMatchObject({ aggregateType: 'Counter', eventType: 'CounterCreated' });
    });

    it('期待バージョンが一致しない場合は OptimisticLockError を raise する', async () => {
      const { repository } = setup();
      const id = CounterId.generate();
      const created = createCounter(id, 10);
      await either((raise) => repository.save(raise, created));

      // 同じ作成コマンドをもう一度保存する(期待バージョン 0、実際は 1)
      const result = await either((raise) => repository.save(raise, created));

      expect(result).toEqual({
        ok: false,
        error: {
          type: 'OptimisticLockError',
          aggregateId: id,
          expectedVersion: 0,
          actualVersion: 1,
        },
      });
    });

    it('スナップショット戦略が true の場合、スナップショットリクエストを記録する', async () => {
      const { snapshotRequestStore, repository } = setup({ strategy: alwaysSnapshotStrategy });
      const id = CounterId.generate();

      await either((raise) => repository.save(raise, createCounter(id, 10)));

      expect(snapshotRequestStore.findByAggregateId(id)).toMatchObject({
        aggregateType: 'Counter',
        aggregateVersion: 1,
        status: 'PENDING',
      });
    });

    it('スナップショット戦略が false の場合、スナップショットリクエストを記録しない', async () => {
      const { snapshotRequestStore, repository } = setup({ strategy: neverSnapshotStrategy });

      await either((raise) => repository.save(raise, createCounter(CounterId.generate(), 10)));

      expect(snapshotRequestStore.size()).toBe(0);
    });

    it('同一集約のリクエストは最新バージョンで上書きされる', async () => {
      const { snapshotRequestStore, repository } = setup({ strategy: alwaysSnapshotStrategy });
      const id = CounterId.generate();
      const created = createCounter(id, 10);

      await either((raise) => repository.save(raise, created));
      await either((raise) => repository.save(raise, increment(created.aggregate, 5)));

      // UPSERT により1件のみ
      expect(snapshotRequestStore.size()).toBe(1);
      expect(snapshotRequestStore.findByAggregateId(id)?.aggregateVersion).toBe(2);
    });

    it('戦略にはスナップショット以降のイベント数と保存後の集約を渡す', async () => {
      const calls: unknown[] = [];
      const recording: SnapshotStrategy = {
        shouldTakeSnapshot: (context) => {
          calls.push(context);
          return false;
        },
      };
      const { eventStore, snapshotStore, repository } = setup({ strategy: recording });
      const id = CounterId.generate();
      const created = createCounter(id, 10);
      await appendDirectly(eventStore, created);
      await snapshotStore.save(counterSnapshot(id, 1, 10));

      const incremented = increment(created.aggregate, 5);
      await either((raise) => repository.save(raise, incremented));

      expect(calls).toEqual([
        {
          aggregateType: 'Counter',
          aggregate: incremented.aggregate,
          currentVersion: 2,
          eventsSinceSnapshot: 1,
        },
      ]);
    });

    it('スナップショットのバージョンを読めない場合はスナップショットなしとして判定を続ける', async () => {
      const calls: number[] = [];
      const recording: SnapshotStrategy = {
        shouldTakeSnapshot: ({ eventsSinceSnapshot }) => {
          calls.push(eventsSinceSnapshot);
          return true;
        },
      };
      const { snapshotRequestStore, logs, repository } = setup({
        strategy: recording,
        snapshotStore: corruptedSnapshotStore,
      });
      const id = CounterId.generate();

      const result = await either((raise) => repository.save(raise, createCounter(id, 10)));

      expect(result.ok).toBe(true);
      expect(calls).toEqual([1]);
      expect(snapshotRequestStore.size()).toBe(1);
      expect(logs).toEqual([
        `warn: Failed to load snapshot version for Counter/${id}: Corrupted snapshot data`,
      ]);
    });

    it('リクエストの記録に失敗してもイベントの保存は成功する', async () => {
      const failingRequestStore: SnapshotRequestStore = {
        ...createInMemorySnapshotRequestStore(),
        save: async () => {
          throw new Error('request store is down');
        },
      };
      const { logs, repository } = setup({
        strategy: alwaysSnapshotStrategy,
        snapshotRequestStore: failingRequestStore,
      });
      const id = CounterId.generate();

      const result = await either((raise) => repository.save(raise, createCounter(id, 10)));

      expect(result).toMatchObject({ ok: true, value: { newVersion: 1 } });
      expect(logs).toEqual([
        `error: Failed to record snapshot request for Counter/${id}: request store is down`,
      ]);
    });
  });

  describe('破損したスナップショット', () => {
    it('スナップショットを読み込めない場合は全イベントから復元する', async () => {
      const { eventStore, logs, repository } = setup({ snapshotStore: corruptedSnapshotStore });
      const id = CounterId.generate();
      await appendDirectly(eventStore, createCounter(id, 42));

      const loaded = await expectNoEventStoreError((raise) => repository.findById(raise, id));

      expect(loaded).toEqual({ id, value: 42, version: 1 });
      expect(logs).toEqual([
        `warn: Failed to load snapshot for Counter/${id}: Corrupted snapshot data`,
      ]);
    });

    it('スナップショットの読み込み中に呼び出し元の raise が呼ばれた場合は握りつぶさない', async () => {
      type Aborted = { readonly type: 'Aborted' };
      const id = CounterId.generate();

      const result = await either(async (outer: Raise<Aborted>) => {
        const aborting: SnapshotStore = {
          ...corruptedSnapshotStore,
          load: async () => outer({ type: 'Aborted' }),
        };
        const { repository } = setup({ snapshotStore: aborting });
        return either((raise: Raise<EventStoreError>) => repository.findById(raise, id));
      });

      expect(result).toEqual({ ok: false, error: { type: 'Aborted' } });
    });
  });

  describe('スナップショットストアが設定されていない場合', () => {
    it('全イベントから復元する', async () => {
      const { eventStore, repository } = setup({ snapshotStore: null });
      const id = CounterId.generate();
      await appendDirectly(eventStore, createCounter(id, 25));

      const loaded = await expectNoEventStoreError((raise) => repository.findById(raise, id));

      expect(loaded?.value).toBe(25);
    });

    it('save でリクエストを記録しない', async () => {
      const { snapshotRequestStore, repository } = setup({
        strategy: alwaysSnapshotStrategy,
        snapshotStore: null,
      });

      await either((raise) => repository.save(raise, createCounter(CounterId.generate(), 10)));

      expect(snapshotRequestStore.size()).toBe(0);
    });
  });

  describe('generateSnapshot', () => {
    it('集約タイプは集約の定義の type', () => {
      const { repository } = setup();

      expect(repository.aggregateType).toBe('Counter');
    });

    it('集約を復元してスナップショットを生成する', async () => {
      const { eventStore, repository } = setup();
      const id = CounterId.generate();
      await appendDirectly(eventStore, createCounter(id, 42));

      const snapshot = await repository.generateSnapshot(id);

      expect(snapshot).toEqual({
        aggregateId: id,
        aggregateType: 'Counter',
        version: 1,
        state: { id, value: 42, version: 1 },
        createdAt: expect.any(Date),
      } satisfies AggregateSnapshot<unknown>);
    });

    it('存在しない集約に対して undefined を返す', async () => {
      const { repository } = setup();

      expect(await repository.generateSnapshot(CounterId.generate())).toBeUndefined();
    });

    it('集約を復元できない場合は例外を投げる', async () => {
      const broken: EventSerializer = {
        ...counterEventSerializer,
        deserialize: () => {
          throw new Error('corrupted payload');
        },
      };
      const { eventStore, repository } = setup({ serializer: broken });
      const id = CounterId.generate();
      await appendDirectly(eventStore, createCounter(id, 42));

      await expect(repository.generateSnapshot(id)).rejects.toThrow(
        'スナップショット生成のための集約復元に失敗しました: ' +
          'イベントのデシリアライズに失敗しました: corrupted payload',
      );
    });
  });

  describe('exists', () => {
    it('存在する集約に対して true を返す', async () => {
      const { eventStore, repository } = setup();
      const id = CounterId.generate();
      await appendDirectly(eventStore, createCounter(id, 10));

      expect(await expectNoEventStoreError((raise) => repository.exists(raise, id))).toBe(true);
    });

    it('存在しない集約に対して false を返す', async () => {
      const { repository } = setup();

      expect(
        await expectNoEventStoreError((raise) => repository.exists(raise, CounterId.generate())),
      ).toBe(false);
    });
  });

  describe('タイムトラベル', () => {
    it('スナップショットを使わず、全イベントを先頭から適用する', async () => {
      const { eventStore, snapshotStore, repository } = setup();
      const id = CounterId.generate();
      const created = createCounter(id, 10);
      await appendDirectly(eventStore, created);
      await appendDirectly(eventStore, increment(created.aggregate, 5));
      // イベントと食い違うスナップショット。使われれば結果に現れる
      await snapshotStore.save(counterSnapshot(id, 2, 999));

      const atVersion = await expectNoEventStoreError((raise) =>
        repository.findByIdAtVersion(raise, id, 2),
      );
      const atTime = await expectNoEventStoreError((raise) =>
        repository.findByIdAt(raise, id, new Date(Date.now() + 60_000)),
      );

      expect(atVersion).toEqual({ id, value: 15, version: 2 });
      expect(atTime).toEqual({ id, value: 15, version: 2 });
    });
  });
});
