// 移植元:
// - framework/src/jvmMain/kotlin/com/oghrk/es/saga/SagaCommandDelivery.kt
// - framework/src/jvmMain/kotlin/com/oghrk/es/saga/SagaManager.kt(SagaCommandDispatcher)
import { isRaiseSignal } from '../error/raise.ts';
import { createBackground, repeatEvery } from '../internal/background.ts';
import { errorMessage, type Logger } from '../logger.ts';
import type { SagaCommand } from './saga.ts';
import {
  type PendingSagaCommand,
  pendingSagaCommand,
  type SagaCommandSerializer,
  type SagaCommandStore,
} from './saga-command-store.ts';

/**
 * Saga コマンドのディスパッチャー
 *
 * 失敗は例外で通知する({@link SagaCommandDelivery} が捕捉してリトライする)。
 */
export interface SagaCommandDispatcher {
  dispatch(command: SagaCommand): Promise<void>;
}

/**
 * Saga コマンドの at-least-once 配送
 *
 * - {@link SagaCommandDelivery.toPending}: 状態遷移と同じトランザクションで保存するコマンドを作る
 *   (commandId はこの時点の値を保存する)
 * - {@link SagaCommandDelivery.dispatchImmediately}: 保存のコミット後に即時ディスパッチを試みる
 *   (低レイテンシの近道)。失敗してもコマンドは保存済みなので {@link SagaCommandDelivery.processOnce} が回収する
 * - {@link SagaCommandDelivery.processOnce}: 配送漏れ(即時ディスパッチの失敗・状態の保存直後のクラッシュ)を
 *   ポーリングで回収する。{@link createSagaCommandWorker} から呼ばれる
 */
export interface SagaCommandDelivery {
  readonly commandStore: SagaCommandStore;
  /** 保存する配送待ちのコマンドを作る */
  toPending(
    sagaType: string,
    sagaId: string,
    commands: readonly SagaCommand[],
  ): readonly PendingSagaCommand[];
  /**
   * 保存済みのコマンドの即時ディスパッチを試みる
   *
   * `pending` と `commands` は {@link SagaCommandDelivery.toPending} の出力と入力の組であること。
   */
  dispatchImmediately(
    pending: readonly PendingSagaCommand[],
    commands: readonly SagaCommand[],
  ): Promise<void>;
  /**
   * 配送待ちのコマンドを回収して配送する
   *
   * @param limit 1回に回収する最大数(既定は 50)
   * @returns 配送に成功したコマンド数
   */
  processOnce(limit?: number): Promise<number>;
}

/**
 * Saga コマンドの at-least-once 配送を作る
 *
 * @param options.maxRetryCount 最大リトライ回数。超えたコマンドは DEAD になる(既定は 5)
 * @param options.logger 失敗のログの出力先(既定は `console`)
 */
export function createSagaCommandDelivery(options: {
  readonly commandStore: SagaCommandStore;
  readonly serializer: SagaCommandSerializer;
  readonly dispatcher: SagaCommandDispatcher;
  readonly maxRetryCount?: number;
  readonly logger?: Logger;
}): SagaCommandDelivery {
  const { commandStore, serializer, dispatcher, maxRetryCount = 5, logger = console } = options;

  /** ディスパッチャーの任意の失敗をリトライの仕組み(markAsFailed)に変換する */
  const dispatchAndMark = async (entry: PendingSagaCommand, command: () => SagaCommand) => {
    try {
      await dispatcher.dispatch(command());
      await commandStore.markAsProcessed(entry.id);
      return true;
    } catch (error) {
      if (isRaiseSignal(error)) throw error;
      const message = errorMessage(error);
      const status = await commandStore.markAsFailed(entry.id, message, maxRetryCount);
      if (status === 'DEAD') {
        logger.warn(
          `Saga command moved to DEAD after ${entry.retryCount + 1} retries: ${entry.id} ` +
            `(${entry.commandType} for saga ${entry.sagaType}/${entry.sagaId}) - ${message}`,
        );
      } else {
        logger.error(
          `Failed to dispatch saga command (will retry): ${entry.id} (${entry.commandType}) - ${message}`,
        );
      }
      return false;
    }
  };

  return {
    commandStore,
    toPending: (sagaType, sagaId, commands) =>
      commands.map((command) =>
        pendingSagaCommand({
          sagaType,
          sagaId,
          commandType: command.type,
          commandId: command.commandId,
          payload: serializer.serialize(command),
        }),
      ),
    dispatchImmediately: async (pending, commands) => {
      for (const [index, entry] of pending.entries()) {
        const command = commands[index];
        if (command !== undefined) await dispatchAndMark(entry, () => command);
      }
    },
    processOnce: async (limit = 50) => {
      let count = 0;
      for (const entry of await commandStore.findPending(limit)) {
        if (
          await dispatchAndMark(entry, () =>
            serializer.deserialize(entry.payload, entry.commandType),
          )
        ) {
          count++;
        }
      }
      return count;
    },
  };
}

/** Saga コマンドの配送ワーカーの設定 */
export type SagaCommandWorkerConfig = {
  /** ポーリング間隔(ミリ秒。既定は 500) */
  readonly pollingInterval: number;
  /** 1回のポーリングで処理する最大コマンド数(既定は 50) */
  readonly batchSize: number;
};

/** 即時ディスパッチの取りこぼしをバックグラウンドのポーリングで回収するワーカー */
export interface SagaCommandWorker {
  /** 1回のポーリングを実行し、配送したコマンド数を返す */
  processOnce(): Promise<number>;
  /** バックグラウンドでのポーリングを開始する */
  start(): void;
  /** ポーリングを停止する。処理中のバッチがあれば、その完了を待つ */
  stop(): Promise<void>;
  /** 実行中かどうか */
  readonly isRunning: boolean;
}

/**
 * 同一プロセス内で動く Saga コマンドの配送ワーカーを作る
 *
 * 即時ディスパッチの取りこぼし(一時障害・状態の保存直後のクラッシュ)を回収する。
 * `createSnapshotWorker` と同じ形。
 *
 * @param options.logger 失敗のログの出力先(既定は `console`)
 * @param options.signal 中断されるとワーカーを止める(移植元で注入する CoroutineScope に当たる)
 */
export function createSagaCommandWorker(options: {
  readonly delivery: SagaCommandDelivery;
  readonly config?: Partial<SagaCommandWorkerConfig>;
  readonly logger?: Logger;
  readonly signal?: AbortSignal;
}): SagaCommandWorker {
  const { delivery, logger = console } = options;
  const config: SagaCommandWorkerConfig = {
    pollingInterval: 500,
    batchSize: 50,
    ...options.config,
  };
  const processOnce = () => delivery.processOnce(config.batchSize);

  const poll = (signal: AbortSignal) =>
    repeatEvery(
      config.pollingInterval,
      signal,
      processOnce,
      (error) => logger.error(`Error in saga command worker polling: ${errorMessage(error)}`),
      { immediately: true },
    );

  const background = createBackground(options.signal);

  return {
    processOnce,
    start: () => {
      if (background.isRunning) {
        logger.warn('SagaCommandWorker is already running');
        return;
      }
      background.start([poll]);
    },
    stop: () => background.stop(),
    get isRunning() {
      return background.isRunning;
    },
  };
}
