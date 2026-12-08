// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/Counter.kt

import {
  type Aggregate,
  type AggregateId,
  type Awe,
  createEventSerializer,
  defineAggregate,
  defineAggregateId,
  defineEvent,
  type EventOf,
  jsonPayloadCodec,
  type SnapshotSerializer,
} from '@ts-es/core';
import { z } from 'zod';

export const CounterId = defineAggregateId('CounterId');
export type CounterId = AggregateId<'CounterId'>;

const counterId = z.string().transform((value) => CounterId.unsafeFrom(value));

export const CounterCreated = defineEvent({
  type: 'CounterCreated',
  schema: z.object({ counterId, initialValue: z.number() }),
});
export type CounterCreated = EventOf<typeof CounterCreated>;

export const CounterIncremented = defineEvent({
  type: 'CounterIncremented',
  schema: z.object({ counterId, amount: z.number() }),
});
export type CounterIncremented = EventOf<typeof CounterIncremented>;

export const CounterDecremented = defineEvent({
  type: 'CounterDecremented',
  schema: z.object({ counterId, amount: z.number() }),
});
export type CounterDecremented = EventOf<typeof CounterDecremented>;

export type CounterEvent = CounterCreated | CounterIncremented | CounterDecremented;

/** Counter のイベントを扱うシリアライザ(移植元の TestEventSerializer に相当) */
export const counterEventSerializer = createEventSerializer([
  CounterCreated,
  CounterIncremented,
  CounterDecremented,
]);

const counterSnapshotState = z.object({ id: counterId, value: z.number(), version: z.number() });

/**
 * Counter の集約を JSON で扱うスナップショットシリアライザ(移植元の TestSnapshotSerializer に相当)
 *
 * 移植元と同じく、集約タイプに関係なく Counter として扱う(異なる集約タイプの管理のテスト用)。
 */
export const counterSnapshotSerializer: SnapshotSerializer = {
  serialize: (state) => jsonPayloadCodec.encode(state),
  deserialize: (payload) => counterSnapshotState.parse(jsonPayloadCodec.decode(payload)),
};

type CounterState = {
  readonly id: CounterId;
  readonly value: number;
};

export const Counter = defineAggregate({
  type: 'Counter',
  initial: {
    event: 'CounterCreated',
    create: (event: CounterCreated): CounterState => ({
      id: event.counterId,
      value: event.initialValue,
    }),
  },
  evolve: (state: CounterState, event: CounterIncremented | CounterDecremented): CounterState => {
    switch (event.type) {
      case 'CounterIncremented':
        return { ...state, value: state.value + event.amount };
      case 'CounterDecremented':
        return { ...state, value: state.value - event.amount };
    }
  },
});

export type Counter = Aggregate<CounterState>;

export const createCounter = (counterId: CounterId, initialValue = 0): Awe<Counter, CounterEvent> =>
  Counter.create({ type: 'CounterCreated', counterId, initialValue });

export const increment = (counter: Counter, amount = 1): Awe<Counter, CounterEvent> =>
  Counter.emit(counter, { type: 'CounterIncremented', counterId: counter.id, amount });

export const decrement = (counter: Counter, amount = 1): Awe<Counter, CounterEvent> =>
  Counter.emit(counter, { type: 'CounterDecremented', counterId: counter.id, amount });

/** 複数イベントを1コマンドで発行する emit の検証用 */
export const adjust = (counter: Counter, up: number, down: number): Awe<Counter, CounterEvent> =>
  Counter.emit(
    counter,
    { type: 'CounterIncremented', counterId: counter.id, amount: up },
    { type: 'CounterDecremented', counterId: counter.id, amount: down },
  );
