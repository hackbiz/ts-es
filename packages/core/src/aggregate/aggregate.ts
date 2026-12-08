// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/core/aggregate/AggregateRoot.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/core/aggregate/AggregateFactory.kt
import type { DomainEvent } from '../event/event.ts';

/** 集約。状態にフレームワークが管理する version を加えたもの */
export type Aggregate<S> = S & { readonly version: number };

/**
 * 集約とその変更によって生成されたイベントのペア(AggregateWithEvents)
 *
 * コマンドは通常これを返す。`aggregateType` は集約の定義の `type` で、イベントの保存と配信に使う
 * (集約の状態には含めない)。
 */
export type Awe<A, E> = {
  readonly aggregateType: string;
  readonly aggregate: A;
  readonly events: readonly E[];
};

/**
 * 集約の振る舞い
 *
 * @typeParam S 集約の状態(version を除く)
 * @typeParam I 初期化イベント(集約の最初のイベント)
 * @typeParam E 初期化後に発行されるイベント
 */
export type AggregateDefinition<
  T extends string,
  S,
  I extends DomainEvent,
  E extends DomainEvent,
> = {
  readonly type: T;
  /** 初期化イベントから新規集約(version = 1)を生成し、そのイベントと共に返す */
  create(event: I): Awe<Aggregate<S>, I | E>;
  /** イベントを順に適用した新しい集約と、発行したイベントを返す。1イベントごとに version を1進める */
  emit(aggregate: Aggregate<S>, ...events: readonly E[]): Awe<Aggregate<S>, I | E>;
  /**
   * 条件が true の場合のみ `build` のイベントを {@link emit} する。false なら `build` を評価しない
   *
   * 条件は呼び出し時点で評価される。{@link andThen} の連鎖内で使う場合は、連鎖途中の集約の
   * フィールドではなく、コマンド冒頭で取り出した値を条件にすること。
   */
  emitIf(aggregate: Aggregate<S>, condition: boolean, build: () => E): Awe<Aggregate<S>, I | E>;
  /**
   * 集約から生成したイベントリストを順に {@link emit} する
   *
   * 「直前のイベント適用後の状態を引数に取る純関数」へのディスパッチ用。条件分岐は
   * {@link emitIf} に閉じること。
   */
  emitAll(
    aggregate: Aggregate<S>,
    build: (aggregate: Aggregate<S>) => readonly E[],
  ): Awe<Aggregate<S>, I | E>;
  /**
   * イベントリストから集約を復元する。空リストでは undefined を返す
   *
   * 先頭は初期化イベントでなければならない。異なる場合は実際の型と期待型が分かるメッセージで
   * 例外を投げる(保存済みイベントの不整合は回復不能なため)。
   */
  reconstitute(events: readonly (I | E)[]): Aggregate<S> | undefined;
};

/**
 * 集約を定義する
 *
 * ```ts
 * const Counter = defineAggregate({
 *   type: 'Counter',
 *   initial: {
 *     event: 'CounterCreated',
 *     create: (event: CounterCreated): CounterState => ({ id: event.counterId, value: 0 }),
 *   },
 *   evolve: (state: CounterState, event: CounterIncremented): CounterState => ({
 *     ...state,
 *     value: state.value + event.amount,
 *   }),
 * });
 * type Counter = Aggregate<CounterState>;
 *
 * const increment = (counter: Counter, amount: number) =>
 *   Counter.emit(counter, { type: 'CounterIncremented', counterId: counter.id, amount });
 * ```
 *
 * - `initial.create` は初期化イベントから状態を作る。`initial.event` はその `type`
 * - `evolve` は初期化後のイベントを状態に適用する純粋関数。version は扱わない
 * - 状態に `version` を含めることはできない(フレームワークが管理する)
 */
export function defineAggregate<
  const T extends string,
  S extends object,
  I extends DomainEvent,
  E extends DomainEvent,
>(definition: {
  readonly type: T;
  readonly initial: {
    readonly event: I['type'];
    // version はフレームワークが管理するため、状態に含められないようにする
    readonly create: (event: I) => S & { readonly version?: never };
  };
  readonly evolve: (state: S, event: E) => S;
}): AggregateDefinition<T, S, I, E> {
  const { type, initial, evolve } = definition;

  const apply = (aggregate: Aggregate<S>, event: E): Aggregate<S> => ({
    ...evolve(aggregate, event),
    version: aggregate.version + 1,
  });

  const start = (event: I): Aggregate<S> => ({ ...initial.create(event), version: 1 });

  const emit = (aggregate: Aggregate<S>, events: readonly E[]): Awe<Aggregate<S>, I | E> => ({
    aggregateType: type,
    aggregate: events.reduce(apply, aggregate),
    events,
  });

  return {
    type,
    create: (event) => ({ aggregateType: type, aggregate: start(event), events: [event] }),
    emit: (aggregate, ...events) => emit(aggregate, events),
    emitIf: (aggregate, condition, build) => emit(aggregate, condition ? [build()] : []),
    emitAll: (aggregate, build) => emit(aggregate, build(aggregate)),
    reconstitute: (events) => {
      const [first, ...rest] = events;
      if (first === undefined) return undefined;
      if (first.type !== initial.event) {
        throw new Error(
          `イベントリストの先頭 (${first.type}) は初期化イベント (${initial.event}) ではありません。` +
            '集約の最初のイベントが初期化イベントであることを確認してください',
        );
      }
      // I と E は type で判別する。先頭は直前の検証で I、以降は初期化後のイベント E として扱う
      return (rest as readonly E[]).reduce(apply, start(first as I));
    },
  };
}

/**
 * 結果の集約に次のコマンドを適用し、両方のイベントを結合した {@link Awe} を返す
 *
 * 複数コマンドの連鎖時に、後段の戻り値だけを返して前段のイベントを失うミスを防ぐ。
 * `f` の中から呼び出し元の `raise` にエラーを送れる。
 */
export function andThen<A, E>(awe: Awe<A, E>, f: (aggregate: A) => Awe<A, E>): Awe<A, E> {
  const next = f(awe.aggregate);
  return {
    aggregateType: next.aggregateType,
    aggregate: next.aggregate,
    events: [...awe.events, ...next.events],
  };
}

/**
 * イベント保存時に期待する集約バージョン(イベント適用前のバージョン)
 *
 * コマンド実行後の集約はイベント数分だけ version が進んでいるため、保存時の楽観ロックには
 * `aggregate.version - events.length` を渡す。
 */
export function expectedVersion(awe: Awe<Aggregate<unknown>, unknown>): number {
  return awe.aggregate.version - awe.events.length;
}
