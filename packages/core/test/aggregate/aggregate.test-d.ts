import { describe, expectTypeOf, it } from 'vitest';
import {
  Counter,
  type CounterEvent,
  CounterId,
  createCounter,
} from '../../../testing/fixtures/counter.ts';
import { type Awe, andThen, defineAggregate } from '../../src/index.ts';

const id = CounterId.generate();

describe('defineAggregate', () => {
  it('集約は状態に version を加えた型になる', () => {
    expectTypeOf(createCounter(id).aggregate).toEqualTypeOf<Counter>();
    expectTypeOf<Counter>().toEqualTypeOf<
      { readonly id: CounterId; readonly value: number } & {
        readonly version: number;
      }
    >();
  });

  it('コマンドは集約と全イベント型の Awe を返す', () => {
    expectTypeOf(createCounter(id)).toEqualTypeOf<Awe<Counter, CounterEvent>>();
  });

  it('初期化イベントは既存の集約に emit できない', () => {
    const counter = createCounter(id).aggregate;
    // @ts-expect-error 初期化イベントは create でのみ発行する
    Counter.emit(counter, { type: 'CounterCreated', counterId: id, initialValue: 0 });
  });

  it('initial.event は初期化イベントの type と一致しなければならない', () => {
    type Created = { readonly type: 'Created' };
    type Renamed = { readonly type: 'Renamed' };
    defineAggregate({
      type: 'Sample',
      // @ts-expect-error 'Renamed' は初期化イベントの type ではない
      initial: { event: 'Renamed', create: (_: Created) => ({}) },
      evolve: (state: object, _: Renamed) => state,
    });
  });

  it('状態に version を含めることはできない', () => {
    type Created = { readonly type: 'Created' };
    defineAggregate({
      type: 'Sample',
      // @ts-expect-error version はフレームワークが管理する
      initial: { event: 'Created', create: (_: Created) => ({ version: 1 }) },
      evolve: (state: { version: number }, _: Created) => state,
    });
  });
});

describe('emitIf / emitAll', () => {
  it('初期化後のイベントだけを受け付け、Awe を返す', () => {
    const counter = createCounter(id).aggregate;
    expectTypeOf(
      Counter.emitIf(counter, true, () => ({
        type: 'CounterIncremented',
        counterId: id,
        amount: 1,
      })),
    ).toEqualTypeOf<Awe<Counter, CounterEvent>>();
    expectTypeOf(Counter.emitAll(counter, () => [])).toEqualTypeOf<Awe<Counter, CounterEvent>>();

    // @ts-expect-error 初期化イベントは create でのみ発行する
    Counter.emitAll(counter, () => [{ type: 'CounterCreated', counterId: id, initialValue: 0 }]);
  });
});

describe('andThen', () => {
  it('Awe の型を保つ', () => {
    expectTypeOf(andThen(createCounter(id), (c) => Counter.emit(c))).toEqualTypeOf<
      Awe<Counter, CounterEvent>
    >();
  });
});
