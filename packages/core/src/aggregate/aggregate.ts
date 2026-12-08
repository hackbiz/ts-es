// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/core/aggregate/AggregateRoot.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/core/aggregate/AggregateFactory.kt

/** 集約が扱うイベント。`type` タグ付きの判別共用体 */
export type AggregateEvent = { readonly type: string };

/** 集約。状態にフレームワークが管理する version を加えたもの */
export type Aggregate<S> = S & { readonly version: number };

/**
 * 集約とその変更によって生成されたイベントのペア(AggregateWithEvents)
 *
 * コマンドは通常これを返す。
 */
export type Awe<A, E> = { readonly aggregate: A; readonly events: readonly E[] };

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
  I extends AggregateEvent,
  E extends AggregateEvent,
> = {
  readonly type: T;
  /** 初期化イベントから新規集約(version = 1)を生成し、そのイベントと共に返す */
  create(event: I): Awe<Aggregate<S>, I | E>;
  /** イベントを順に適用した新しい集約と、発行したイベントを返す。1イベントごとに version を1進める */
  emit(aggregate: Aggregate<S>, ...events: readonly E[]): Awe<Aggregate<S>, I | E>;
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
  I extends AggregateEvent,
  E extends AggregateEvent,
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

  return {
    type,
    create: (event) => ({ aggregate: start(event), events: [event] }),
    emit: (aggregate, ...events) => ({ aggregate: events.reduce(apply, aggregate), events }),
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
  return { aggregate: next.aggregate, events: [...awe.events, ...next.events] };
}
