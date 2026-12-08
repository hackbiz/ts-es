// 移植元:
// - framework-test-support/src/main/kotlin/com/oghrk/es/testing/AggregateFixture.kt
// - framework-test-support/src/main/kotlin/com/oghrk/es/testing/GivenStage.kt
// - framework-test-support/src/main/kotlin/com/oghrk/es/testing/GivenNothingStage.kt
// - framework-test-support/src/main/kotlin/com/oghrk/es/testing/WhenStage.kt
// - framework-test-support/src/main/kotlin/com/oghrk/es/testing/EventAssertionScope.kt
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import {
  type Awe,
  type DomainError,
  type DomainEvent,
  either,
  type Raise,
  type Result,
} from '@ts-es/core';

/**
 * 集約の Given-When-Then テストフィクスチャ
 *
 * ```ts
 * const { given, givenNothing } = aggregateFixture(Counter.reconstitute);
 *
 * given({ type: 'CounterCreated', counterId: id, initialValue: 0 })
 *   .whenCommand((raise, counter) => increment(counter, 5))
 *   .thenEvents(({ single }) => single('CounterIncremented', (event) => expect(event.amount).toBe(5)))
 *   .thenState((counter) => expect(counter.value).toBe(5));
 * ```
 *
 * 検証の失敗は `node:assert` の `AssertionError` で通知する(テストランナーに依存しない)。
 */
export type AggregateFixture<A, E extends DomainEvent> = {
  /** 事前イベントから集約を復元する */
  readonly given: (...events: readonly [E, ...E[]]) => GivenStage<A, E>;
  /** 事前イベントなしで、集約を生成するファクトリを検証する */
  readonly givenNothing: () => GivenNothingStage<A, E>;
};

/** 事前イベントから復元した集約にコマンドを実行するステージ */
export type GivenStage<A, E extends DomainEvent> = {
  /**
   * 集約に対してコマンドを実行する
   *
   * `raise` を必要とするコマンドも、不要なコマンドもそのまま呼び出せる。
   */
  readonly whenCommand: (
    command: (raise: Raise<DomainError>, aggregate: A) => Awe<A, E>,
  ) => WhenStage<A, E>;
};

/** 事前イベントなしで集約を生成するステージ */
export type GivenNothingStage<A, E extends DomainEvent> = {
  /** 集約を生成するファクトリを実行する。`raise` を必要とするファクトリもそのまま呼び出せる */
  readonly whenCreate: (factory: (raise: Raise<DomainError>) => Awe<A, E>) => WhenStage<A, E>;
};

/** コマンドの実行結果を検証するステージ */
export type WhenStage<A, E extends DomainEvent> = {
  /** コマンドが成功したことを前提に、発行されたイベントを検証する。続けて thenState を呼べる */
  readonly thenEvents: (assertions: (scope: EventAssertions<E>) => void) => ThenChain<A>;
  /** コマンドが成功したことを前提に、集約の状態を検証する */
  readonly thenState: (assertions: (aggregate: A) => void) => void;
  /**
   * コマンドが指定した `type` のエラーで失敗したことを検証し、`assertions` でエラーの内容を検証する
   *
   * エラーの型は型引数で渡す(`thenError<CounterTooLarge>('CounterTooLarge', …)`)。
   */
  readonly thenError: <T extends DomainError = DomainError>(
    type: T['type'],
    assertions?: (error: T) => void,
  ) => void;
};

/** thenEvents の後に thenState を呼ぶための連鎖 */
export type ThenChain<A> = {
  /** 集約の状態を検証する */
  readonly thenState: (assertions: (aggregate: A) => void) => void;
};

/** thenEvents で発行されたイベントの型・件数・内容を検証するスコープ */
export type EventAssertions<E extends DomainEvent> = {
  /** 発行されたイベント */
  readonly events: readonly E[];
  /** イベントが1件だけ発行され、指定した `type` であることを検証する */
  readonly single: <T extends E['type']>(
    type: T,
    assertions?: (event: Extract<E, { readonly type: T }>) => void,
  ) => void;
  /** 指定インデックスのイベントが指定した `type` であることを検証する */
  readonly event: <T extends E['type']>(
    index: number,
    type: T,
    assertions?: (event: Extract<E, { readonly type: T }>) => void,
  ) => void;
  /** 発行されたイベントの件数を検証する */
  readonly hasSize: (expected: number) => void;
  /** 発行されたイベントの `type` の並びを検証する */
  readonly hasTypes: (...types: readonly E['type'][]) => void;
  /** イベントが発行されていないことを検証する */
  readonly isEmpty: () => void;
};

/**
 * 集約の Given-When-Then テストフィクスチャを作る
 *
 * @param reconstitute イベント列から集約を復元する関数(`Counter.reconstitute` など)
 */
export function aggregateFixture<A, E extends DomainEvent>(
  reconstitute: (events: readonly E[]) => A | undefined,
): AggregateFixture<A, E> {
  return {
    given: (...events) => {
      if (events.length === 0) {
        throw new Error(
          'given には1件以上のイベントが必要です。事前イベントが無い場合は givenNothing() を使ってください',
        );
      }
      const aggregate = reconstitute(events);
      if (aggregate === undefined) {
        throw new Error(`given のイベントから集約を復元できませんでした: ${format(events)}`);
      }
      return {
        whenCommand: (command) =>
          whenStage(either((raise: Raise<DomainError>) => command(raise, aggregate))),
      };
    },
    givenNothing: () => ({
      whenCreate: (factory) => whenStage(either((raise: Raise<DomainError>) => factory(raise))),
    }),
  };
}

function whenStage<A, E extends DomainEvent>(
  result: Result<DomainError, Awe<A, E>>,
): WhenStage<A, E> {
  const expectSuccess = (): Awe<A, E> => {
    if (!result.ok) {
      assert.fail(
        `コマンドは成功するはずでしたが DomainError で失敗しました: ${format(result.error)}`,
      );
    }
    return result.value;
  };

  return {
    thenEvents: (assertions) => {
      const awe = expectSuccess();
      assertions(eventAssertions(awe.events));
      return { thenState: (stateAssertions) => stateAssertions(awe.aggregate) };
    },
    thenState: (assertions) => assertions(expectSuccess().aggregate),
    thenError: <T extends DomainError>(type: T['type'], assertions?: (error: T) => void) => {
      if (result.ok) {
        assert.fail(
          `コマンドは ${type} で失敗するはずでしたが成功しました: ` +
            `aggregate=${format(result.value.aggregate)}, events=${format(result.value.events)}`,
        );
      }
      const { error } = result;
      assert.equal(
        error.type,
        type,
        `コマンドは ${type} で失敗するはずでしたが ${error.type} で失敗しました: ${format(error)}`,
      );
      // type の一致を確認済み。エラーの型は呼び出し側が型引数で宣言したものとして扱う
      assertions?.(error as T);
    },
  };
}

function eventAssertions<E extends DomainEvent>(events: readonly E[]): EventAssertions<E> {
  const types = () => format(events.map((event) => event.type));

  const eventAt = <T extends E['type']>(index: number, type: T): Extract<E, { type: T }> => {
    const event = events[index];
    if (event === undefined) {
      assert.fail(
        `インデックス ${index} のイベントはありません。発行されたイベントは ${events.length} 件です: ${types()}`,
      );
    }
    assert.equal(
      event.type,
      type,
      `インデックス ${index} のイベントは ${type} のはずでしたが ${event.type} でした: ${format(event)}`,
    );
    // type の一致を確認済み。E は type で判別する共用体なので Extract で絞った型として扱う
    return event as Extract<E, { type: T }>;
  };

  return {
    events,
    single: (type, assertions) => {
      assert.equal(
        events.length,
        1,
        `イベントは 1 件のはずでしたが ${events.length} 件でした: ${types()}`,
      );
      const event = eventAt(0, type);
      assertions?.(event);
    },
    event: (index, type, assertions) => {
      const event = eventAt(index, type);
      assertions?.(event);
    },
    hasSize: (expected) => {
      assert.equal(
        events.length,
        expected,
        `イベントは ${expected} 件のはずでしたが ${events.length} 件でした: ${types()}`,
      );
    },
    hasTypes: (...expected) => {
      assert.deepEqual(
        events.map((event) => event.type),
        expected,
        `イベントの type の並びが一致しません: 期待 ${format(expected)}, 実際 ${types()}`,
      );
    },
    isEmpty: () => {
      assert.equal(
        events.length,
        0,
        `イベントは発行されないはずでしたが ${events.length} 件ありました: ${types()}`,
      );
    },
  };
}

/** 失敗メッセージ用に値を整形する(入れ子のオブジェクトも省略しない) */
const format = (value: unknown): string => inspect(value, { depth: null, breakLength: Infinity });
