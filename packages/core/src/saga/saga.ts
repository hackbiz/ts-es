// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/saga/Saga.kt
import type { CommandId } from '../command/command.ts';
import type { DomainEvent } from '../event/event.ts';

/** Saga のステータス */
export type SagaStatus =
  | 'STARTED'
  | 'IN_PROGRESS'
  | 'COMPENSATING'
  | 'COMPLETED'
  | 'FAILED'
  | 'TIMED_OUT';

/**
 * Saga の状態。Saga ごとにこの型を拡張した readonly なプレーンオブジェクトを使う
 *
 * 楽観ロックのバージョンは状態に含めない({@link SagaStateEnvelope} が持つ)。
 */
export type SagaState = {
  readonly sagaId: string;
  readonly status: SagaStatus;
  readonly currentStep: string;
  readonly startedAt: Date;
  /** この時刻を過ぎても終了していなければタイムアウトとして扱う。無ければタイムアウトしない */
  readonly timeoutAt?: Date;
  /** 相関ID。設定すると永続化され、`SagaStore.findByCorrelationId` で検索できる */
  readonly correlationId?: string;
};

/**
 * Saga が発行するコマンド
 *
 * `type` はコマンドの判別子で、永続化するコマンドタイプ(移植元の simpleName)にもなる。
 * `commandId` は at-least-once 配送の重複検知キーになるため、構築時に一度だけ生成して固定すること。
 * `type` / `commandId` / `metadata` を持つ {@link Command} は SagaCommand でもあり、
 * `createCommandBusSagaCommandDispatcher` で CommandBus に渡せる。
 */
export type SagaCommand = {
  readonly type: string;
  readonly commandId: CommandId;
};

/** Saga のエラー */
export type SagaError = {
  readonly code: string;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
};

/** Saga のエラーを作る。details の既定は空 */
export function sagaError(
  code: string,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): SagaError {
  return { code, message, details };
}

/**
 * Saga の状態遷移の結果
 *
 * - `Proceed`: 次のステップへ進む
 * - `Compensate`: 補償処理を開始する
 * - `Complete`: Saga を完了する
 * - `Fail`: Saga を失敗として終了する
 * - `Ignore`: 何もしない(イベントを無視する)
 *
 * 値は `SagaTransition.proceed(…)` などで作る。
 */
export type SagaTransition<S extends SagaState> =
  | {
      readonly type: 'Proceed';
      readonly newState: S;
      readonly commands: readonly SagaCommand[];
    }
  | {
      readonly type: 'Compensate';
      readonly newState: S;
      readonly compensations: readonly SagaCommand[];
    }
  | { readonly type: 'Complete'; readonly finalState: S }
  | { readonly type: 'Fail'; readonly state: S; readonly error: SagaError }
  | { readonly type: 'Ignore'; readonly state: S };

type TransitionOf<S extends SagaState, T extends SagaTransition<S>['type']> = Extract<
  SagaTransition<S>,
  { readonly type: T }
>;

export const SagaTransition = {
  /** 次のステップへ進み、コマンドを発行する */
  proceed: <S extends SagaState>(
    newState: S,
    commands: readonly SagaCommand[] = [],
  ): TransitionOf<S, 'Proceed'> => ({ type: 'Proceed', newState, commands }),
  /** 補償処理を開始し、補償コマンドを発行する */
  compensate: <S extends SagaState>(
    newState: S,
    compensations: readonly SagaCommand[] = [],
  ): TransitionOf<S, 'Compensate'> => ({ type: 'Compensate', newState, compensations }),
  /** Saga を完了する */
  complete: <S extends SagaState>(finalState: S): TransitionOf<S, 'Complete'> => ({
    type: 'Complete',
    finalState,
  }),
  /** Saga を失敗として終了する */
  fail: <S extends SagaState>(state: S, error: SagaError): TransitionOf<S, 'Fail'> => ({
    type: 'Fail',
    state,
    error,
  }),
  /** 何もしない */
  ignore: <S extends SagaState>(state: S): TransitionOf<S, 'Ignore'> => ({
    type: 'Ignore',
    state,
  }),
};

/**
 * Saga の定義
 *
 * 値は {@link defineSaga} で作る。メソッドの引数は双変(メソッド記法)なので、状態とイベントの型が
 * 異なる Saga を型引数を省略した `Saga` として同じ配列で扱える。SagaManager は
 * `handledEventTypes` と `sagaType` で振り分けるため、各 Saga には自分の型の状態とイベントだけが渡る。
 */
export interface Saga<S extends SagaState = SagaState, E extends DomainEvent = DomainEvent> {
  /** Saga の一意な識別子 */
  readonly sagaType: string;
  /** 処理するイベントの `type` */
  readonly handledEventTypes: ReadonlySet<string>;
  /** タイムアウト期間(ミリ秒)。開始時に timeoutAt を決めるのに使う。無ければタイムアウトしない */
  readonly timeout?: number;
  /** このイベントで Saga を開始するかどうか */
  shouldStart(event: E): boolean;
  /** イベントから関連する Saga ID を取り出す。無ければ undefined */
  extractSagaId(event: E): string | undefined;
  /** 開始イベントから初期状態を作る */
  createInitialState(startEvent: E): S;
  /** イベントを処理して状態遷移を返す */
  handle(state: S, event: E): SagaTransition<S>;
  /** タイムアウトしたときの状態遷移 */
  onTimeout(state: S): SagaTransition<S>;
}

/**
 * Saga を定義する
 *
 * ```ts
 * const orderSaga = defineSaga<OrderSagaState, OrderEvent>({
 *   sagaType: 'OrderSaga',
 *   handledEventTypes: ['OrderCreated', 'PaymentCompleted', 'PaymentFailed'],
 *   shouldStart: (event) => event.type === 'OrderCreated',
 *   extractSagaId: (event) => event.orderId,
 *   createInitialState: (event) => ({ sagaId: event.orderId, status: 'STARTED', … }),
 *   handle: (state, event) => {
 *     switch (event.type) {
 *       case 'PaymentCompleted':
 *         return SagaTransition.complete({ ...state, status: 'COMPLETED' });
 *       case 'PaymentFailed':
 *         return SagaTransition.compensate({ ...state, status: 'COMPENSATING' }, [cancelOrder(state)]);
 *       default:
 *         return SagaTransition.ignore(state);
 *     }
 *   },
 * });
 * ```
 *
 * `onTimeout` を省略すると、`TIMEOUT` エラーで Saga を失敗させる(移植元のデフォルトメソッド)。
 */
export function defineSaga<S extends SagaState, E extends DomainEvent>(definition: {
  readonly sagaType: string;
  readonly handledEventTypes: readonly E['type'][];
  readonly timeout?: number;
  readonly shouldStart: (event: E) => boolean;
  readonly extractSagaId: (event: E) => string | undefined;
  readonly createInitialState: (startEvent: E) => S;
  readonly handle: (state: S, event: E) => SagaTransition<S>;
  readonly onTimeout?: (state: S) => SagaTransition<S>;
}): Saga<S, E> {
  return {
    ...definition,
    handledEventTypes: new Set(definition.handledEventTypes),
    onTimeout:
      definition.onTimeout ??
      ((state) => SagaTransition.fail(state, sagaError('TIMEOUT', 'Saga timed out'))),
  };
}
