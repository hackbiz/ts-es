// 移植元:
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/core/aggregate/AggregateRootTest.kt
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/core/aggregate/AggregateFactoryTest.kt
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/core/aggregate/AggregateWithEventsTest.kt
import { describe, expect, it } from 'vitest';
import {
  adjust,
  Counter,
  type CounterEvent,
  CounterId,
  createCounter,
  decrement,
  increment,
} from '../../../testing/fixtures/counter.ts';
import { andThen, either, expectedVersion, type Raise } from '../../src/index.ts';

const id = CounterId.generate();

describe('emit', () => {
  it('イベントを適用した新しい状態と発行イベントのペアを返す', () => {
    const counter = createCounter(id, 10).aggregate;

    const result = increment(counter, 5);

    expect(result.aggregate.value).toBe(15);
    expect(result.events).toEqual([{ type: 'CounterIncremented', counterId: id, amount: 5 }]);
  });

  it('集約タイプ(定義の type)を Awe に持たせる', () => {
    const counter = createCounter(id, 10).aggregate;

    expect(increment(counter, 5).aggregateType).toBe('Counter');
    expect(
      Counter.emitIf(counter, false, () => ({
        type: 'CounterIncremented',
        counterId: id,
        amount: 1,
      })).aggregateType,
    ).toBe('Counter');
    expect(Counter.emitAll(counter, () => []).aggregateType).toBe('Counter');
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
    expect(result.aggregateType).toBe('Counter');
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
    expect(result.aggregateType).toBe('Counter');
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

describe('emit の連鎖(Step パターン)', () => {
  it('イベントなしの emit は空のイベントリストを持つ Awe を返す(toAwe 相当)', () => {
    const counter = createCounter(id, 0).aggregate;

    const awe = Counter.emit(counter);

    expect(awe.aggregate).toBe(counter);
    expect(awe.events).toEqual([]);
  });

  it('イベントを apply して version を進め、events に追記する', () => {
    const result = andThen(createCounter(id, 10), (counter) =>
      Counter.emit(counter, { type: 'CounterIncremented', counterId: id, amount: 5 }),
    );

    expect(result.aggregate.value).toBe(15);
    expect(result.aggregate.version).toBe(2);
    expect(result.events).toEqual([
      { type: 'CounterCreated', counterId: id, initialValue: 10 },
      { type: 'CounterIncremented', counterId: id, amount: 5 },
    ]);
  });

  it('連鎖後も expectedVersion が apply 開始前の version と一致する', () => {
    const base = createCounter(id, 0).aggregate;

    const result = andThen(
      Counter.emit(base, { type: 'CounterIncremented', counterId: id, amount: 3 }),
      (counter) => Counter.emit(counter, { type: 'CounterDecremented', counterId: id, amount: 1 }),
    );

    expect(result.aggregate.value).toBe(2);
    expect(result.aggregate.version).toBe(base.version + 2);
    expect(expectedVersion(result)).toBe(base.version);
  });
});

describe('emitIf', () => {
  it('条件が true のときイベントを emit する', () => {
    const result = andThen(createCounter(id, 0), (counter) =>
      Counter.emitIf(counter, true, () => ({
        type: 'CounterIncremented',
        counterId: id,
        amount: 7,
      })),
    );

    expect(result.aggregate.value).toBe(7);
    expect(result.events).toHaveLength(2);
  });

  it('条件が false のとき build を評価せず何も変えない', () => {
    let built = false;

    const result = andThen(createCounter(id, 0), (counter) =>
      Counter.emitIf(counter, false, () => {
        built = true;
        return { type: 'CounterIncremented', counterId: id, amount: 7 };
      }),
    );

    expect(built).toBe(false);
    expect(result.aggregate.value).toBe(0);
    expect(result.aggregate.version).toBe(1);
    expect(result.events).toHaveLength(1);
  });

  it('build 内から呼び出し元の raise にエラーを送れる', () => {
    type CounterLocked = { readonly type: 'CounterLocked' };

    const result = either((raise: Raise<CounterLocked>) =>
      Counter.emitIf(createCounter(id, 0).aggregate, true, () => raise({ type: 'CounterLocked' })),
    );

    expect(result).toEqual({ ok: false, error: { type: 'CounterLocked' } });
  });
});

describe('emitAll', () => {
  it('build に直前 emit 適用後の集約を渡す', () => {
    let observed = -1;

    andThen(
      andThen(createCounter(id, 0), (counter) => increment(counter, 5)),
      (counter) =>
        Counter.emitAll(counter, (current) => {
          observed = current.value;
          return [{ type: 'CounterIncremented', counterId: id, amount: current.value }];
        }),
    );

    expect(observed).toBe(5);
  });

  it('生成されたイベントを順に apply し version を件数分進める', () => {
    const result = andThen(createCounter(id, 10), (counter) =>
      Counter.emitAll(counter, () => [
        { type: 'CounterIncremented', counterId: id, amount: 5 },
        { type: 'CounterDecremented', counterId: id, amount: 3 },
      ]),
    );

    expect(result.aggregate.value).toBe(12);
    expect(result.aggregate.version).toBe(3);
    expect(result.events).toEqual<CounterEvent[]>([
      { type: 'CounterCreated', counterId: id, initialValue: 10 },
      { type: 'CounterIncremented', counterId: id, amount: 5 },
      { type: 'CounterDecremented', counterId: id, amount: 3 },
    ]);
    expect(expectedVersion(result)).toBe(0);
  });

  it('空リストを返した場合は何も変えない', () => {
    const result = andThen(createCounter(id, 10), (counter) => Counter.emitAll(counter, () => []));

    expect(result.aggregate.value).toBe(10);
    expect(result.aggregate.version).toBe(1);
    expect(result.events).toHaveLength(1);
  });

  it('build 内から呼び出し元の raise にエラーを送れる', () => {
    type CounterLocked = { readonly type: 'CounterLocked' };

    const result = either((raise: Raise<CounterLocked>) =>
      Counter.emitAll(createCounter(id, 0).aggregate, () => raise({ type: 'CounterLocked' })),
    );

    expect(result).toEqual({ ok: false, error: { type: 'CounterLocked' } });
  });
});
