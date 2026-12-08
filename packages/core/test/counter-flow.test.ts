// Counter で「定義 → コマンド → インメモリ保存 → 再構築」を縦に通す
// EventStore / Repository は P1 で移植するため、ここではテスト内の Map で保存を代用する
// ユースケースは framework-test-support の CounterCommands.kt(IncrementCounterCommandHandler)に対応する
import { describe, expect, it } from 'vitest';
import { type Awe, either, ensureNotNull, type Raise } from '../src/index.ts';
import { Counter, type CounterEvent, createCounter, increment } from './fixtures/counter.ts';

type CounterNotFound = { readonly type: 'CounterNotFound'; readonly counterId: string };

const createStore = () => {
  const streams = new Map<string, readonly CounterEvent[]>();
  const key = (counterId: string) => `${Counter.type}:${counterId}`;
  return {
    save: (awe: Awe<Counter, CounterEvent>): void => {
      const k = key(awe.aggregate.id);
      streams.set(k, [...(streams.get(k) ?? []), ...awe.events]);
    },
    load: (counterId: string): Counter | undefined =>
      Counter.reconstitute(streams.get(key(counterId)) ?? []),
  };
};

const incrementCounter = (
  raise: Raise<CounterNotFound>,
  store: ReturnType<typeof createStore>,
  counterId: string,
  amount: number,
): Counter => {
  const counter = ensureNotNull(raise, store.load(counterId), () => ({
    type: 'CounterNotFound',
    counterId,
  }));
  const result = increment(counter, amount);
  store.save(result);
  return result.aggregate;
};

describe('Counter の縦断フロー', () => {
  it('作成・保存したカウンターにコマンドを適用し、保存済みイベントから同じ状態を再構築できる', () => {
    const store = createStore();
    store.save(createCounter('counter-1', 10));

    const result = either((raise: Raise<CounterNotFound>) => {
      incrementCounter(raise, store, 'counter-1', 5);
      return incrementCounter(raise, store, 'counter-1', 2);
    });

    expect(result).toEqual({ ok: true, value: { id: 'counter-1', value: 17, version: 3 } });
    expect(store.load('counter-1')).toEqual({ id: 'counter-1', value: 17, version: 3 });
  });

  it('存在しないカウンターへのコマンドは CounterNotFound になる', () => {
    const store = createStore();

    const result = either((raise: Raise<CounterNotFound>) =>
      incrementCounter(raise, store, 'missing', 1),
    );

    expect(result).toEqual({
      ok: false,
      error: { type: 'CounterNotFound', counterId: 'missing' },
    });
    expect(store.load('missing')).toBeUndefined();
  });
});
