import { createInMemoryEventStore } from '@ts-es/testing';
import { describe, expectTypeOf, it } from 'vitest';
import {
  Counter,
  type CounterId,
  counterEventSerializer,
} from '../../../testing/fixtures/counter.ts';
import {
  createEventSourcedRepository,
  createTimeTravelRepository,
  defineAggregate,
  type EventSourcedRepository,
  type Raise,
  type TimeTravelRepository,
} from '../../src/index.ts';

const eventStore = createInMemoryEventStore(counterEventSerializer);
const serializer = counterEventSerializer;

describe('createEventSourcedRepository', () => {
  it('集約の状態の id 型で検索する', () => {
    const repository = createEventSourcedRepository({ eventStore, serializer, aggregate: Counter });

    expectTypeOf(repository).toEqualTypeOf<EventSourcedRepository<Counter, CounterId>>();
    expectTypeOf(repository.findById).parameter(1).toEqualTypeOf<CounterId>();
    expectTypeOf(repository.findById).returns.toEqualTypeOf<Promise<Counter | undefined>>();
  });

  it('呼び出し元はより広いエラー型の Raise を渡せる', () => {
    const repository = createEventSourcedRepository({ eventStore, serializer, aggregate: Counter });
    const findAny = (raise: Raise<{ readonly type: string }>, id: CounterId) =>
      repository.findById(raise, id);

    expectTypeOf(findAny).returns.toEqualTypeOf<Promise<Counter | undefined>>();
  });

  it('状態に id を持たない集約は扱えない', () => {
    type Created = { readonly type: 'Created' };
    const Anonymous = defineAggregate({
      type: 'Anonymous',
      initial: { event: 'Created', create: (_: Created) => ({ value: 0 }) },
      evolve: (state: { value: number }, _: Created) => state,
    });

    // @ts-expect-error 状態に id がない
    createEventSourcedRepository({ eventStore, serializer, aggregate: Anonymous });
  });
});

describe('createTimeTravelRepository', () => {
  it('EventSourcedRepository と TimeTravelRepository の両方を満たす', () => {
    const repository = createTimeTravelRepository({ eventStore, serializer, aggregate: Counter });

    expectTypeOf(repository).toEqualTypeOf<
      EventSourcedRepository<Counter, CounterId> & TimeTravelRepository<Counter, CounterId>
    >();
  });
});
