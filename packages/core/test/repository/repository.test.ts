// 移植元:
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/core/repository/DefaultEventSourcedRepositoryTest.kt
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/TimeTravelRepositoryTest.kt
//   (スナップショットを使わない範囲。スナップショットは P5)
//
// 移植元の appendEvents は呼び出しごとに expectedVersion を 0 から数えるため、2 回目以降の呼び出しが
// 楽観ロックで失敗していた(either が結果を捨てるので気付かない)。ここではストアの現在バージョンから
// 数え、保存の成功も検証する。また時刻の比較は実時間ではなく明示した occurredAt で行う
import { createInMemoryEventStore } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  Counter,
  type CounterEvent,
  CounterId,
  counterEventSerializer,
} from '../../../testing/fixtures/counter.ts';
import {
  createEventSourcedRepository,
  createTimeTravelRepository,
  type EventSerializer,
  type EventStoreError,
  either,
  eventEnvelope,
  type Raise,
} from '../../src/index.ts';

const setup = (serializer: EventSerializer = counterEventSerializer) => {
  const eventStore = createInMemoryEventStore(counterEventSerializer);

  const appendEvents = async (
    id: CounterId,
    events: readonly CounterEvent[],
    occurredAt?: Date,
  ): Promise<void> => {
    for (const payload of events) {
      const expectedVersion = await eventStore.getAggregateVersion(id);
      const envelope = eventEnvelope({
        payload,
        aggregateId: id,
        aggregateType: 'Counter',
        ...(occurredAt !== undefined && { occurredAt }),
      });
      const result = await either((raise) =>
        eventStore.append(raise, id, 'Counter', [envelope], expectedVersion),
      );
      expect(result.ok).toBe(true);
    }
  };

  return {
    eventStore,
    appendEvents,
    repository: createEventSourcedRepository({ eventStore, serializer, aggregate: Counter }),
    timeTravel: createTimeTravelRepository({ eventStore, serializer, aggregate: Counter }),
  };
};

/** EventStoreError が起きないことを検証して値を取り出す(移植元の expectNoEventStoreError) */
const expectNoEventStoreError = async <A>(
  block: (raise: Raise<EventStoreError>) => Promise<A>,
): Promise<A> => {
  const result = await either(block);
  if (!result.ok) expect.fail(`EventStoreError が発生しました: ${JSON.stringify(result.error)}`);
  return result.value;
};

const created = (counterId: CounterId, initialValue: number): CounterEvent => ({
  type: 'CounterCreated',
  counterId,
  initialValue,
});
const incremented = (counterId: CounterId, amount: number): CounterEvent => ({
  type: 'CounterIncremented',
  counterId,
  amount,
});
const decremented = (counterId: CounterId, amount: number): CounterEvent => ({
  type: 'CounterDecremented',
  counterId,
  amount,
});

describe('createEventSourcedRepository', () => {
  describe('findById', () => {
    it('イベントから集約を正しく復元する', async () => {
      const { appendEvents, repository } = setup();
      const id = CounterId.generate();
      await appendEvents(id, [created(id, 10), incremented(id, 5)]);

      const counter = await expectNoEventStoreError((raise) => repository.findById(raise, id));

      expect(counter).toEqual({ id, value: 15, version: 2 });
    });

    it('イベントが存在しない場合は undefined を返す', async () => {
      const { repository } = setup();

      const counter = await expectNoEventStoreError((raise) =>
        repository.findById(raise, CounterId.generate()),
      );

      expect(counter).toBeUndefined();
    });

    it('デシリアライズ失敗時は黙殺せず DeserializationError を raise する', async () => {
      // 2件目以降の読み出しで壊れるシリアライザ(保存済みイベントの破損を模擬)
      const broken: EventSerializer = {
        ...counterEventSerializer,
        deserialize: (payload, eventType, schemaVersion) => {
          if (eventType === 'CounterIncremented') throw new Error('corrupted payload');
          return counterEventSerializer.deserialize(payload, eventType, schemaVersion);
        },
      };
      const { appendEvents, repository } = setup(broken);
      const id = CounterId.generate();
      await appendEvents(id, [created(id, 10), incremented(id, 5)]);

      const result = await either((raise: Raise<EventStoreError>) =>
        repository.findById(raise, id),
      );

      // 不完全な履歴(1件目だけ)から復元せず、エラー内容で位置を特定できる
      expect(result).toEqual({
        ok: false,
        error: {
          type: 'DeserializationError',
          message: 'イベントのデシリアライズに失敗しました: corrupted payload',
          eventType: 'CounterIncremented',
          eventId: expect.any(String),
          schemaVersion: 1,
          cause: expect.any(Error),
        },
      });
    });

    it('デシリアライズ中に呼び出し元の raise が呼ばれた場合は DeserializationError に変換しない', async () => {
      type Aborted = { readonly type: 'Aborted' };
      const id = CounterId.generate();

      const result = await either(async (outer: Raise<Aborted>) => {
        const aborting: EventSerializer = {
          ...counterEventSerializer,
          deserialize: () => outer({ type: 'Aborted' }),
        };
        const { appendEvents, repository } = setup(aborting);
        await appendEvents(id, [created(id, 0)]);
        return either((raise: Raise<EventStoreError>) => repository.findById(raise, id));
      });

      expect(result).toEqual({ ok: false, error: { type: 'Aborted' } });
    });

    it('複数イベントの順序が正しく適用される', async () => {
      const { appendEvents, repository } = setup();
      const id = CounterId.generate();
      await appendEvents(id, [
        created(id, 0),
        incremented(id, 3),
        decremented(id, 1),
        incremented(id, 7),
      ]);

      const counter = await expectNoEventStoreError((raise) => repository.findById(raise, id));

      expect(counter?.value).toBe(9);
      expect(counter?.version).toBe(4);
    });
  });

  describe('exists', () => {
    it('存在する集約に対して true を返す', async () => {
      const { appendEvents, repository } = setup();
      const id = CounterId.generate();
      await appendEvents(id, [created(id, 0)]);

      expect(await expectNoEventStoreError((raise) => repository.exists(raise, id))).toBe(true);
    });

    it('存在しない集約に対して false を返す', async () => {
      const { repository } = setup();

      expect(
        await expectNoEventStoreError((raise) => repository.exists(raise, CounterId.generate())),
      ).toBe(false);
    });
  });

  it('独自のメソッドを加えたリポジトリを組み立てられる', async () => {
    const { appendEvents, repository } = setup();
    const counterRepository = {
      ...repository,
      // カスタムロジックの例
      findByMinValue: (_minValue: number): readonly CounterEvent[] => [],
    };
    const id = CounterId.generate();
    await appendEvents(id, [created(id, 100)]);

    const counter = await expectNoEventStoreError((raise) => counterRepository.findById(raise, id));

    expect(counter?.value).toBe(100);
    expect(counterRepository.findByMinValue(50)).toEqual([]);
  });
});

describe('createTimeTravelRepository', () => {
  const t1 = new Date('2024-01-01T00:00:00Z');
  const t2 = new Date('2024-02-01T00:00:00Z');
  const t3 = new Date('2024-03-01T00:00:00Z');

  const appendHistory = async (
    appendEvents: ReturnType<typeof setup>['appendEvents'],
    id: CounterId,
  ) => {
    await appendEvents(id, [created(id, 10)], t1);
    await appendEvents(id, [incremented(id, 5)], t2);
    await appendEvents(id, [incremented(id, 3)], t3);
  };

  describe('findByIdAt', () => {
    it('指定時点までの全イベントが反映される', async () => {
      const { appendEvents, timeTravel } = setup();
      const id = CounterId.generate();
      await appendHistory(appendEvents, id);

      const atT3 = await expectNoEventStoreError((raise) => timeTravel.findByIdAt(raise, id, t3));

      expect(atT3).toEqual({ id, value: 18, version: 3 });
    });

    it('指定時点より後のイベントは反映されない', async () => {
      const { appendEvents, timeTravel } = setup();
      const id = CounterId.generate();
      await appendHistory(appendEvents, id);
      const queryTime = new Date('2024-01-15T00:00:00Z');

      const atQueryTime = await expectNoEventStoreError((raise) =>
        timeTravel.findByIdAt(raise, id, queryTime),
      );

      expect(atQueryTime).toEqual({ id, value: 10, version: 1 });
    });

    it('全イベント後の時点では最終状態を返す', async () => {
      const { appendEvents, timeTravel } = setup();
      const id = CounterId.generate();
      await appendHistory(appendEvents, id);

      const future = await expectNoEventStoreError((raise) =>
        timeTravel.findByIdAt(raise, id, new Date('2025-01-01T00:00:00Z')),
      );

      expect(future?.value).toBe(18);
    });

    it('イベントが存在しない場合は undefined を返す', async () => {
      const { timeTravel } = setup();

      const result = await expectNoEventStoreError((raise) =>
        timeTravel.findByIdAt(raise, CounterId.generate(), t1),
      );

      expect(result).toBeUndefined();
    });

    it('指定時点より前にイベントがない場合は undefined を返す', async () => {
      const { appendEvents, timeTravel } = setup();
      const id = CounterId.generate();
      await appendEvents(id, [created(id, 10)], new Date('2024-06-01T00:00:00Z'));

      const result = await expectNoEventStoreError((raise) => timeTravel.findByIdAt(raise, id, t1));

      expect(result).toBeUndefined();
    });
  });

  describe('findByIdAtVersion', () => {
    it('指定バージョンでの集約状態が正しく復元される', async () => {
      const { appendEvents, timeTravel } = setup();
      const id = CounterId.generate();
      await appendEvents(id, [created(id, 0), incremented(id, 10), incremented(id, 20)]);

      const at = (version: number) =>
        expectNoEventStoreError((raise) => timeTravel.findByIdAtVersion(raise, id, version));

      expect(await at(1)).toEqual({ id, value: 0, version: 1 });
      expect(await at(2)).toEqual({ id, value: 10, version: 2 });
      expect(await at(3)).toEqual({ id, value: 30, version: 3 });
    });

    it('存在しない集約のバージョンを指定すると undefined を返す', async () => {
      const { timeTravel } = setup();

      const result = await expectNoEventStoreError((raise) =>
        timeTravel.findByIdAtVersion(raise, CounterId.generate(), 5),
      );

      expect(result).toBeUndefined();
    });

    it('findById / exists も使える', async () => {
      const { appendEvents, timeTravel } = setup();
      const id = CounterId.generate();
      await appendEvents(id, [created(id, 42)]);

      expect(
        await expectNoEventStoreError((raise) => timeTravel.findById(raise, id)),
      ).toMatchObject({ value: 42 });
      expect(await expectNoEventStoreError((raise) => timeTravel.exists(raise, id))).toBe(true);
    });
  });
});
