// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/saga/SagaManager.kt

import { isRaiseSignal } from '../error/raise.ts';
import type { DomainEvent } from '../event/event.ts';
import { createBackground, repeatEvery } from '../internal/background.ts';
import { errorMessage, type Logger } from '../logger.ts';
import type { Saga, SagaCommand, SagaState, SagaStatus, SagaTransition } from './saga.ts';
import type { SagaCommandDelivery, SagaCommandDispatcher } from './saga-command-delivery.ts';
import type { SagaStore } from './saga-store.ts';

/** SagaManager の設定 */
export type SagaManagerConfig = {
  /** タイムアウトを確認する間隔(ミリ秒。既定は 30000) */
  readonly timeoutCheckInterval: number;
  /** コマンドのディスパッチャー */
  readonly commandDispatcher?: SagaCommandDispatcher | undefined;
  /**
   * コマンドの at-least-once 配送
   *
   * 設定すると、コマンドを状態遷移と同じトランザクションで保存し、即時ディスパッチの失敗は
   * `createSagaCommandWorker` が回収する。設定しなければ `commandDispatcher` へ直接ディスパッチする
   * (失敗はログに出すだけのベストエフォート = at-most-once)。
   */
  readonly commandDelivery?: SagaCommandDelivery | undefined;
};

/** Saga のライフサイクルとイベントの振り分けを管理する */
export interface SagaManager {
  /**
   * イベントを処理する
   *
   * イベントの `type` を処理する Saga ごとに、開始イベントなら新しい Saga を開始し、それ以外なら
   * extractSagaId で見つけた Saga を継続する。Saga ごとの失敗はログに出して、他の Saga の処理を続ける。
   */
  handle(event: DomainEvent): Promise<void>;
  /** タイムアウトの確認(`timeoutCheckInterval` ごと)を開始する */
  startTimeoutProcessing(): void;
  /** タイムアウトの確認を停止する。処理中の確認があれば、その完了を待つ */
  stopTimeoutProcessing(): Promise<void>;
}

/** 終了したステータス。これらの Saga へのイベントは無視する */
const TERMINAL_STATUSES: ReadonlySet<SagaStatus> = new Set(['COMPLETED', 'FAILED', 'TIMED_OUT']);

/**
 * SagaManager を作る
 *
 * ```ts
 * const sagaManager = createSagaManager({
 *   sagaStore,
 *   sagas: [orderSaga],
 *   config: { commandDispatcher, commandDelivery },
 * });
 * await sagaManager.handle(event);
 * sagaManager.startTimeoutProcessing();
 * ```
 *
 * - 開始イベントの再配信では、既存の Saga(進行中・完了済みを問わない)を初期状態で上書きしない
 * - 状態の更新は楽観ロックで行い、並行遷移に負けた遷移は破棄する(イベントは at-least-once で
 *   再配信されるため、必要なら最新の状態で再処理される)
 *
 * @param options.logger 失敗のログの出力先(既定は `console`)
 * @param options.signal 中断されるとタイムアウトの確認を止める(移植元で注入する CoroutineScope に当たる)
 */
export function createSagaManager(options: {
  readonly sagaStore: SagaStore;
  readonly sagas: readonly Saga[];
  readonly config?: Partial<SagaManagerConfig>;
  readonly logger?: Logger;
  readonly signal?: AbortSignal;
}): SagaManager {
  const { sagaStore, sagas, logger = console } = options;
  const {
    timeoutCheckInterval = 30_000,
    commandDispatcher,
    commandDelivery,
  } = options.config ?? {};
  const sagasByEventType = Map.groupBy(
    sagas.flatMap((saga) => [...saga.handledEventTypes].map((eventType) => ({ eventType, saga }))),
    ({ eventType }) => eventType,
  );

  /**
   * `commandDelivery` が無いときのベストエフォートの配送(at-most-once)。失敗はログに出すだけで失われる
   */
  const dispatchCommands = async (commands: readonly SagaCommand[]) => {
    if (commandDispatcher === undefined) return;
    for (const command of commands) {
      try {
        await commandDispatcher.dispatch(command);
      } catch (error) {
        if (isRaiseSignal(error)) throw error;
        logger.error(
          `Failed to dispatch saga command (configure commandDelivery for at-least-once): ${errorMessage(error)}`,
        );
      }
    }
  };

  const processTransition = async (
    saga: Saga,
    expectedVersion: number,
    transition: SagaTransition<SagaState>,
  ) => {
    if (transition.type === 'Ignore') return;
    const { newState, commands } = stateAndCommands(transition);

    // 楽観ロック: 並行遷移に負けたらこの遷移を破棄する
    let saved: boolean;
    if (commandDelivery !== undefined) {
      // 状態遷移とコマンドの保存を原子的に行い、コミット後に即時ディスパッチを試みる。
      // 失敗してもコマンドは保存済みなので、SagaCommandWorker が回収する(at-least-once)
      const pending = commandDelivery.toPending(saga.sagaType, newState.sagaId, commands);
      saved = await sagaStore.updateWithCommands(
        saga.sagaType,
        newState,
        expectedVersion,
        pending,
        commandDelivery.commandStore,
      );
      if (saved) await commandDelivery.dispatchImmediately(pending, commands);
    } else {
      saved = await sagaStore.update(saga.sagaType, newState, expectedVersion);
      if (saved) await dispatchCommands(commands);
    }

    if (!saved) {
      logger.warn(
        `Saga ${saga.sagaType} (${newState.sagaId}) transition discarded due to concurrent modification ` +
          `(expected version ${expectedVersion})`,
      );
    } else if (transition.type === 'Fail') {
      logger.error(
        `Saga ${saga.sagaType} failed: ${transition.error.code} - ${transition.error.message}`,
      );
    }
  };

  const startNewSaga = async (saga: Saga, event: DomainEvent) => {
    const initialState = saga.createInitialState(event);
    // at-least-once 配信での開始イベントの再配信のガード:
    // 既存の Saga(進行中・完了済みを問わない)を初期状態で上書きしない
    if ((await sagaStore.load(saga.sagaType, initialState.sagaId)) !== undefined) return;
    // load と insert の間に他のインスタンスが開始した(ストアの一意制約が防壁)
    if (!(await sagaStore.insert(saga.sagaType, initialState))) return;

    // 最初のイベントを処理する(insert 直後のバージョンは 1)
    await processTransition(saga, 1, saga.handle(initialState, event));
  };

  const continueSaga = async (saga: Saga, sagaId: string, event: DomainEvent) => {
    const envelope = await sagaStore.load(saga.sagaType, sagaId);
    if (envelope === undefined) {
      logger.warn(`Saga ${saga.sagaType} not found for id ${sagaId}`);
      return;
    }
    // 完了・失敗・タイムアウトした Saga は無視する
    if (TERMINAL_STATUSES.has(envelope.state.status)) return;
    await processTransition(saga, envelope.version, saga.handle(envelope.state, event));
  };

  const handleForSaga = async (saga: Saga, event: DomainEvent) => {
    if (saga.shouldStart(event)) {
      await startNewSaga(saga, event);
      return;
    }
    const sagaId = saga.extractSagaId(event);
    if (sagaId !== undefined) await continueSaga(saga, sagaId, event);
  };

  const processTimeouts = async () => {
    for (const saga of sagas) {
      try {
        for (const envelope of await sagaStore.findTimedOut(saga.sagaType)) {
          await processTransition(saga, envelope.version, saga.onTimeout(envelope.state));
        }
      } catch (error) {
        logger.error(`Error processing timeouts for saga ${saga.sagaType}: ${errorMessage(error)}`);
      }
    }
  };

  const background = createBackground(options.signal);

  return {
    handle: async (event) => {
      for (const { saga } of sagasByEventType.get(event.type) ?? []) {
        try {
          await handleForSaga(saga, event);
        } catch (error) {
          logger.error(
            `Error handling event ${event.type} for saga ${saga.sagaType}: ${errorMessage(error)}`,
          );
        }
      }
    },
    startTimeoutProcessing: () => {
      if (background.isRunning) {
        logger.warn('Saga timeout processing is already running');
        return;
      }
      background.start([
        (signal) =>
          repeatEvery(timeoutCheckInterval, signal, processTimeouts, (error) =>
            logger.error(`Error in saga timeout processing: ${errorMessage(error)}`),
          ),
      ]);
    },
    stopTimeoutProcessing: () => background.stop(),
  };
}

/** 適用する遷移の新しい状態と、発行するコマンド */
function stateAndCommands(
  transition: Exclude<SagaTransition<SagaState>, { readonly type: 'Ignore' }>,
): { readonly newState: SagaState; readonly commands: readonly SagaCommand[] } {
  switch (transition.type) {
    case 'Proceed':
      return { newState: transition.newState, commands: transition.commands };
    case 'Compensate':
      return { newState: transition.newState, commands: transition.compensations };
    case 'Complete':
      return { newState: transition.finalState, commands: [] };
    case 'Fail':
      return { newState: transition.state, commands: [] };
  }
}
