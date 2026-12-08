// 移植元:
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/core/aggregate/AggregateRootTest.kt
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/core/aggregate/AggregateFactoryTest.kt
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/core/aggregate/AggregateWithEventsTest.kt(andThen)
// toAwe / emitIf / emitAll / expectedVersion は P1 で移植する
import { describe, expect, it } from 'vitest';
import { andThen, either, type Raise } from '../../src/index.ts';
import { adjust, Counter, createCounter, decrement, increment } from '../fixtures/counter.ts';

const id = 'counter-1';

describe('emit', () => {
  it('イベントを適用した新しい状態と発行イベントのペアを返す', () => {
    const counter = createCounter(id, 10).aggregate;

    const result = increment(counter, 5);

    expect(result.aggregate.value).toBe(15);
    expect(result.events).toEqual([{ type: 'CounterIncremented', counterId: id, amount: 5 }]);
  });

  it('複数イベントを順に fold し、全イベントを発行順に保持する', () => {
    const counter = createCounter(id, 10).aggregate;

    const result = adjust(counter, 5, 2);

    expect(result.aggregate.value).toBe(13);
    expect(result.aggregate.version).toBe(3);
    expect(result.events).toHaveLength(2);
  });

  it('イベント1件につき version を1進める', () => {
    const counter = createCounter(id, 0).aggregate;
    expect(counter.version).toBe(1);

    const result = increment(counter);

    expect(result.aggregate.version).toBe(2);
  });

  it('元の集約を変更しない', () => {
    const counter = createCounter(id, 10).aggregate;

    increment(counter, 5);

    expect(counter).toEqual({ id, value: 10, version: 1 });
  });
});

describe('create', () => {
  it('初期化イベントから version = 1 の集約と、そのイベントを返す', () => {
    const result = Counter.create({ type: 'CounterCreated', counterId: id, initialValue: 10 });

    expect(result.aggregate.value).toBe(10);
    expect(result.aggregate.version).toBe(1);
    expect(result.events).toEqual([{ type: 'CounterCreated', counterId: id, initialValue: 10 }]);
  });
});

describe('reconstitute', () => {
  it('イベントリストから集約を復元する(version = イベント数)', () => {
    const counter = Counter.reconstitute([
      { type: 'CounterCreated', counterId: id, initialValue: 10 },
      { type: 'CounterIncremented', counterId: id, amount: 5 },
      { type: 'CounterIncremented', counterId: id, amount: 3 },
    ]);

    expect(counter?.value).toBe(18);
    expect(counter?.version).toBe(3);
  });

  it('空リストでは undefined を返す', () => {
    expect(Counter.reconstitute([])).toBeUndefined();
  });

  it('先頭が初期化イベントでない場合、実際の型と期待型の両方が分かるメッセージで fail-fast する', () => {
    expect(() =>
      Counter.reconstitute([{ type: 'CounterIncremented', counterId: id, amount: 5 }]),
    ).toThrow(/CounterIncremented.*CounterCreated/);
  });
});

describe('andThen', () => {
  it('連鎖した両方のコマンドのイベントを発行順に結合する', () => {
    const result = andThen(createCounter(id, 10), (counter) => increment(counter, 5));

    expect(result.aggregate.value).toBe(15);
    expect(result.aggregate.version).toBe(2);
    expect(result.events).toEqual([
      { type: 'CounterCreated', counterId: id, initialValue: 10 },
      { type: 'CounterIncremented', counterId: id, amount: 5 },
    ]);
  });

  it('3段以上の連鎖でもイベントが欠落しない', () => {
    const result = andThen(
      andThen(
        andThen(createCounter(id, 0), (c) => increment(c, 1)),
        (c) => increment(c, 2),
      ),
      (c) => decrement(c, 1),
    );

    expect(result.aggregate.value).toBe(2);
    expect(result.events).toHaveLength(4);
  });

  it('連鎖内から呼び出し元の raise にエラーを送れる', () => {
    type CounterLocked = { readonly type: 'CounterLocked' };

    const result = either((raise: Raise<CounterLocked>) =>
      andThen(createCounter(id, 0), () => raise({ type: 'CounterLocked' })),
    );

    expect(result).toEqual({ ok: false, error: { type: 'CounterLocked' } });
  });
});
