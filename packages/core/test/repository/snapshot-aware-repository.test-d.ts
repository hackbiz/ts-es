import { createInMemoryEventStore } from '@ts-es/testing';
import { describe, expectTypeOf, it } from 'vitest';
import {
  Counter,
  type CounterEvent,
  type CounterId,
  counterEventSerializer,
  createCounter,
} from '../../../testing/fixtures/counter.ts';
import {
  type Awe,
  createSnapshotAwareRepository,
  type Raise,
  type SnapshotAwareRepository,
  type SnapshotHandler,
  type SnapshotStrategy,
} from '../../src/index.ts';

const eventStore = createInMemoryEventStore(counterEventSerializer);
const serializer = counterEventSerializer;

describe('createSnapshotAwareRepository', () => {
  it('集約の状態の id 型と集約のイベント型から推論される', () => {
    const repository = createSnapshotAwareRepository({
      eventStore,
      serializer,
      aggregate: Counter,
    });

    expectTypeOf(repository).toEqualTypeOf<
      SnapshotAwareRepository<Counter, CounterEvent, CounterId>
    >();
    expectTypeOf(repository.findById).parameter(1).toEqualTypeOf<CounterId>();
    expectTypeOf(repository.save).parameter(1).toEqualTypeOf<Awe<Counter, CounterEvent>>();
  });

  it('SnapshotWorker のハンドラとして渡せる', () => {
    const repository = createSnapshotAwareRepository({
      eventStore,
      serializer,
      aggregate: Counter,
    });

    expectTypeOf(repository).toExtend<SnapshotHandler>();
  });

  it('コマンドの結果をそのまま保存でき、呼び出し元はより広いエラー型の Raise を渡せる', () => {
    const repository = createSnapshotAwareRepository({
      eventStore,
      serializer,
      aggregate: Counter,
    });
    const save = (raise: Raise<{ readonly type: string }>, id: CounterId) =>
      repository.save(raise, createCounter(id, 0));

    expectTypeOf(save).returns.resolves.toHaveProperty('newVersion');
  });

  it('戦略は集約の型で判定でき、集約を問わない戦略も渡せる', () => {
    const byValue: SnapshotStrategy<Counter> = {
      shouldTakeSnapshot: ({ aggregate }) => aggregate.value > 100,
    };
    const anyAggregate: SnapshotStrategy = { shouldTakeSnapshot: () => true };

    createSnapshotAwareRepository({
      eventStore,
      serializer,
      aggregate: Counter,
      snapshotStrategy: byValue,
    });
    createSnapshotAwareRepository({
      eventStore,
      serializer,
      aggregate: Counter,
      snapshotStrategy: anyAggregate,
    });
  });

  it('他の集約の型で判定する戦略は渡せない', () => {
    const byName: SnapshotStrategy<{ readonly name: string }> = {
      shouldTakeSnapshot: ({ aggregate }) => aggregate.name === '',
    };

    createSnapshotAwareRepository({
      eventStore,
      serializer,
      aggregate: Counter,
      // @ts-expect-error Counter には name がない
      snapshotStrategy: byName,
    });
  });
});
