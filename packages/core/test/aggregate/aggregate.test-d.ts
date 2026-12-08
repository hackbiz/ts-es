import { describe, expectTypeOf, it } from 'vitest';
import { type Awe, andThen, defineAggregate } from '../../src/index.ts';
import { Counter, type CounterEvent, createCounter } from '../fixtures/counter.ts';

describe('defineAggregate', () => {
  it('集約は状態に version を加えた型になる', () => {
    expectTypeOf(createCounter('a').aggregate).toEqualTypeOf<Counter>();
    expectTypeOf<Counter>().toEqualTypeOf<
      { readonly id: string; readonly value: number } & {
        readonly version: number;
      }
    >();
  });

  it('コマンドは集約と全イベント型の Awe を返す', () => {
    expectTypeOf(createCounter('a')).toEqualTypeOf<Awe<Counter, CounterEvent>>();
  });

  it('初期化イベントは既存の集約に emit できない', () => {
    const counter = createCounter('a').aggregate;
    // @ts-expect-error 初期化イベントは create でのみ発行する
    Counter.emit(counter, { type: 'CounterCreated', counterId: 'a', initialValue: 0 });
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

describe('andThen', () => {
  it('Awe の型を保つ', () => {
    expectTypeOf(andThen(createCounter('a'), (c) => Counter.emit(c))).toEqualTypeOf<
      Awe<Counter, CounterEvent>
    >();
  });
});
