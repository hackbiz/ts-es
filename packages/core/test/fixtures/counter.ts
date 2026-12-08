// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/Counter.kt
import { z } from 'zod';
import {
  type Aggregate,
  type AggregateId,
  type Awe,
  createEventSerializer,
  defineAggregate,
  defineAggregateId,
  defineEvent,
  type EventOf,
} from '../../src/index.ts';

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
