// 移植元:
// - framework-test-support/src/test/kotlin/com/oghrk/es/testing/AggregateFixtureTest.kt
// - framework-test-support/src/test/kotlin/com/oghrk/es/testing/EventSourcingSpecTest.kt
//   (EventSourcingSpec は移植せず、aggregateFixture の分割代入で同じ書き方になることを検証する)
import { AssertionError } from 'node:assert';
import { ensure, type Raise } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import {
  adjust,
  Counter,
  type CounterEvent,
  CounterId,
  createCounter,
  decrement,
  increment,
} from '../fixtures/counter.ts';
import { aggregateFixture } from '../src/index.ts';

type CounterTooLargeError = { readonly type: 'CounterTooLarge'; readonly value: number };

const tooLarge = (value: number): CounterTooLargeError => ({ type: 'CounterTooLarge', value });

/** Counter に Raise を必要とするコマンドを追加した拡張(テスト用) */
const incrementSafe = (raise: Raise<CounterTooLargeError>, counter: Counter, amount = 1) => {
  ensure(raise, counter.value + amount <= 100, () => tooLarge(counter.value + amount));
  return increment(counter, amount);
};

const id = CounterId.generate();
const counterFixture = () => aggregateFixture(Counter.reconstitute);

describe('AggregateFixture', () => {
  describe('given + whenCommand + thenEvents', () => {
    it('発行されたイベントの型と件数を検証できる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 0 })
        .whenCommand((_raise, counter) => increment(counter, 5))
        .thenEvents(({ single }) => {
          single('CounterIncremented', (event) => {
            expect(event.amount).toBe(5);
          });
        });
    });

    it('hasSize と hasTypes で複数の観点を検証できる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 10 })
        .whenCommand((_raise, counter) => increment(counter, 3))
        .thenEvents(({ hasSize, hasTypes }) => {
          hasSize(1);
          hasTypes('CounterIncremented');
        });
    });
  });

  describe('given + whenCommand + thenState', () => {
    it('コマンド実行後の集約の状態を検証できる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 10 })
        .whenCommand((_raise, counter) => decrement(counter, 3))
        .thenState((counter) => {
          expect(counter.value).toBe(7);
        });
    });
  });

  describe('thenEvents + thenState の連鎖', () => {
    it('thenEvents の後に thenState を呼べる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 0 })
        .whenCommand((_raise, counter) => increment(counter, 42))
        .thenEvents(({ single }) => {
          single('CounterIncremented', (event) => {
            expect(event.amount).toBe(42);
          });
        })
        .thenState((counter) => {
          expect(counter.value).toBe(42);
        });
    });
  });

  describe('複数イベントの given', () => {
    it('複数のイベントから集約を復元する', () => {
      counterFixture()
        .given(
          { type: 'CounterCreated', counterId: id, initialValue: 0 },
          { type: 'CounterIncremented', counterId: id, amount: 10 },
          { type: 'CounterDecremented', counterId: id, amount: 3 },
        )
        .whenCommand((_raise, counter) => increment(counter, 5))
        .thenState((counter) => {
          expect(counter.value).toBe(12); // 0 + 10 - 3 + 5
          expect(counter.version).toBe(4);
        });
    });
  });

  describe('givenNothing + whenCreate', () => {
    it('集約を生成するファクトリを検証できる', () => {
      counterFixture()
        .givenNothing()
        .whenCreate(() => createCounter(id, 100))
        .thenEvents(({ single }) => {
          single('CounterCreated', (event) => {
            expect(event.initialValue).toBe(100);
          });
        })
        .thenState((counter) => {
          expect(counter.value).toBe(100);
        });
    });
  });

  describe('Raise を必要とするコマンドの whenCommand', () => {
    it('成功するコマンドを検証できる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 50 })
        .whenCommand((raise, counter) => incrementSafe(raise, counter, 10))
        .thenEvents(({ single }) => {
          single('CounterIncremented', (event) => {
            expect(event.amount).toBe(10);
          });
        })
        .thenState((counter) => {
          expect(counter.value).toBe(60);
        });
    });

    it('失敗するコマンドを thenError で検証できる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 95 })
        .whenCommand((raise, counter) => incrementSafe(raise, counter, 10))
        .thenError('CounterTooLarge');
    });

    it('thenError でエラーの内容も検証できる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 95 })
        .whenCommand((raise, counter) => incrementSafe(raise, counter, 10))
        .thenError<CounterTooLargeError>('CounterTooLarge', (error) => {
          expect(error.value).toBe(105);
        });
    });

    it('Raise を必要とするファクトリを whenCreate で検証できる', () => {
      counterFixture()
        .givenNothing()
        .whenCreate((raise) => raise(tooLarge(101)))
        .thenError<CounterTooLargeError>('CounterTooLarge', (error) => {
          expect(error.value).toBe(101);
        });
    });
  });

  describe('thenEvents のスコープ', () => {
    it('event で指定インデックスのイベントを検証できる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 0 })
        .whenCommand((_raise, counter) => adjust(counter, 5, 2))
        .thenEvents(({ event, events, hasTypes }) => {
          hasTypes('CounterIncremented', 'CounterDecremented');
          event(0, 'CounterIncremented', (incremented) => {
            expect(incremented.amount).toBe(5);
          });
          event(1, 'CounterDecremented', (decremented) => {
            expect(decremented.amount).toBe(2);
          });
          expect(events).toHaveLength(2);
        });
    });

    it('isEmpty でイベントが発行されていないことを検証できる', () => {
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 0 })
        .whenCommand((_raise, counter) =>
          Counter.emitIf(counter, false, () => ({
            type: 'CounterIncremented',
            counterId: id,
            amount: 1,
          })),
        )
        .thenEvents(({ isEmpty }) => {
          isEmpty();
        })
        .thenState((counter) => {
          expect(counter.value).toBe(0);
        });
    });
  });

  describe('given の前提条件', () => {
    it('イベントが空の場合は例外を投げる', () => {
      // @ts-expect-error イベントが空の given は型でも禁止している
      expect(() => counterFixture().given()).toThrow('givenNothing');
    });

    it('集約を復元できない場合は例外を投げる', () => {
      expect(() =>
        aggregateFixture<Counter, CounterEvent>(() => undefined).given({
          type: 'CounterCreated',
          counterId: id,
          initialValue: 0,
        }),
      ).toThrow('集約を復元できませんでした');
    });
  });
});

describe('検証の失敗', () => {
  const failing = () =>
    counterFixture()
      .given({ type: 'CounterCreated', counterId: id, initialValue: 95 })
      .whenCommand((raise, counter) => incrementSafe(raise, counter, 10));

  const succeeding = () =>
    counterFixture()
      .given({ type: 'CounterCreated', counterId: id, initialValue: 0 })
      .whenCommand((_raise, counter) => adjust(counter, 5, 2));

  it('失敗したコマンドに thenEvents を呼ぶと、エラーの内容を表示して失敗する', () => {
    expect(() => failing().thenEvents(() => {})).toThrow(AssertionError);
    expect(() => failing().thenEvents(() => {})).toThrow(
      /成功するはずでしたが DomainError で失敗しました: .*CounterTooLarge.*105/,
    );
  });

  it('失敗したコマンドに thenState を呼ぶと、エラーの内容を表示して失敗する', () => {
    expect(() => failing().thenState(() => {})).toThrow(
      /成功するはずでしたが DomainError で失敗しました: .*CounterTooLarge.*105/,
    );
  });

  it('成功したコマンドに thenError を呼ぶと、集約とイベントを表示して失敗する', () => {
    expect(() => succeeding().thenError('CounterTooLarge')).toThrow(AssertionError);
    expect(() => succeeding().thenError('CounterTooLarge')).toThrow(
      /CounterTooLarge で失敗するはずでしたが成功しました: aggregate=.*value: 3.*events=.*CounterDecremented/s,
    );
  });

  it('別のエラーで失敗したコマンドに thenError を呼ぶと、実際のエラーを表示して失敗する', () => {
    expect(() => failing().thenError('CounterNotFound')).toThrow(
      /CounterNotFound で失敗するはずでしたが CounterTooLarge で失敗しました: .*105/,
    );
  });

  it('thenError の assertions は型が一致しない場合は呼ばれない', () => {
    let called = false;
    expect(() =>
      failing().thenError('CounterNotFound', () => {
        called = true;
      }),
    ).toThrow(AssertionError);
    expect(called).toBe(false);
  });

  it('single はイベントが1件でない場合に失敗する', () => {
    expect(() => succeeding().thenEvents(({ single }) => single('CounterIncremented'))).toThrow(
      /1 件.*2 件.*CounterIncremented.*CounterDecremented/,
    );
  });

  it('single はイベントの型が異なる場合に失敗する', () => {
    expect(() =>
      counterFixture()
        .given({ type: 'CounterCreated', counterId: id, initialValue: 0 })
        .whenCommand((_raise, counter) => increment(counter))
        .thenEvents(({ single }) => single('CounterDecremented')),
    ).toThrow(/CounterDecremented.*CounterIncremented/);
  });

  it('event は指定インデックスのイベントの型が異なる場合に失敗する', () => {
    expect(() => succeeding().thenEvents(({ event }) => event(1, 'CounterIncremented'))).toThrow(
      AssertionError,
    );
  });

  it('event は指定インデックスにイベントが無い場合に失敗する', () => {
    expect(() => succeeding().thenEvents(({ event }) => event(2, 'CounterIncremented'))).toThrow(
      /インデックス 2.*2 件/,
    );
  });

  it('hasSize は件数が異なる場合に失敗する', () => {
    expect(() => succeeding().thenEvents(({ hasSize }) => hasSize(1))).toThrow(AssertionError);
  });

  it('hasTypes は型の並びが異なる場合に失敗する', () => {
    expect(() =>
      succeeding().thenEvents(({ hasTypes }) =>
        hasTypes('CounterDecremented', 'CounterIncremented'),
      ),
    ).toThrow(AssertionError);
    expect(() => succeeding().thenEvents(({ hasTypes }) => hasTypes('CounterIncremented'))).toThrow(
      AssertionError,
    );
  });

  it('isEmpty はイベントがある場合に失敗する', () => {
    expect(() => succeeding().thenEvents(({ isEmpty }) => isEmpty())).toThrow(AssertionError);
  });

  it('assertions 内の失敗はそのまま伝わる', () => {
    expect(() =>
      succeeding().thenState(() => {
        throw new Error('assertion inside');
      }),
    ).toThrow('assertion inside');
  });
});

describe('分割代入での利用(移植元の EventSourcingSpec 相当)', () => {
  const { given, givenNothing } = aggregateFixture(Counter.reconstitute);

  it('given を直接呼べる', () => {
    given({ type: 'CounterCreated', counterId: id, initialValue: 0 })
      .whenCommand((_raise, counter) => increment(counter, 5))
      .thenEvents(({ single }) => {
        single('CounterIncremented', (event) => {
          expect(event.amount).toBe(5);
        });
      })
      .thenState((counter) => {
        expect(counter.value).toBe(5);
      });
  });

  it('givenNothing を直接呼べる', () => {
    givenNothing()
      .whenCreate(() => createCounter(id, 42))
      .thenEvents(({ single }) => {
        single('CounterCreated', (event) => {
          expect(event.initialValue).toBe(42);
        });
      })
      .thenState((counter) => {
        expect(counter.value).toBe(42);
      });
  });

  it('Raise を必要とするコマンドを given から検証できる', () => {
    given({ type: 'CounterCreated', counterId: id, initialValue: 95 })
      .whenCommand((raise, counter) => incrementSafe(raise, counter, 10))
      .thenError<CounterTooLargeError>('CounterTooLarge', (error) => {
        expect(error.value).toBe(105);
      });
  });
});
