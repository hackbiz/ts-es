// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/Counter.kt
// CounterId(UUID の値オブジェクト)は P1 で AggregateId と合わせて移植する。それまでは string で代用する
import { type Aggregate, type Awe, defineAggregate } from '../../src/index.ts';

export type CounterCreated = {
  readonly type: 'CounterCreated';
  readonly counterId: string;
  readonly initialValue: number;
};

export type CounterIncremented = {
  readonly type: 'CounterIncremented';
  readonly counterId: string;
  readonly amount: number;
};

export type CounterDecremented = {
  readonly type: 'CounterDecremented';
  readonly counterId: string;
  readonly amount: number;
};

export type CounterEvent = CounterCreated | CounterIncremented | CounterDecremented;

type CounterState = {
  readonly id: string;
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

export const createCounter = (counterId: string, initialValue = 0): Awe<Counter, CounterEvent> =>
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
