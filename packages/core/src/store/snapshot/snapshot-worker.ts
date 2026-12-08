// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/store/snapshot/SnapshotWorker.kt
import { isRaiseSignal } from '../../error/raise.ts';
import { createBackground, repeatEvery } from '../../internal/background.ts';
import { errorMessage, type Logger } from '../../logger.ts';
import type { SnapshotStore } from '../snapshot-store.ts';
import type { SnapshotHandler } from './snapshot-handler.ts';
import type { SnapshotRequestStore } from './snapshot-request.ts';

/** スナップショットワーカーの設定(時間はミリ秒) */
export type SnapshotWorkerConfig = {
  /** ポーリング間隔(既定は 500) */
  readonly pollingInterval: number;
  /** 1回のポーリングで取得する最大リクエスト数(既定は 50) */
  readonly batchSize: number;
  /** 最大リトライ回数(既定は 3) */
  readonly maxRetryCount: number;
  /** 処理済みリクエストの保持期間(既定は 24 時間) */
  readonly retentionPeriod: number;
  /** 処理済みリクエストを削除する間隔(既定は 1 時間) */
  readonly cleanupInterval: number;
};

const DEFAULT_CONFIG: SnapshotWorkerConfig = {
  pollingInterval: 500,
  batchSize: 50,
  maxRetryCount: 3,
  retentionPeriod: 24 * 60 * 60 * 1000,
  cleanupInterval: 60 * 60 * 1000,
};

/** スナップショットリクエストを消費し、スナップショットを非同期に生成するワーカー */
export interface SnapshotWorker {
  /** 1回のポーリングを実行し、処理したリクエスト数を返す */
  processOnce(): Promise<number>;
  /** バックグラウンドでのポーリングと、処理済みリクエストの定期削除を開始する */
  start(): void;
  /** ポーリングを停止する。実行中のポーリングがあれば、その完了を待つ */
  stop(): Promise<void>;
  /** 実行中かどうか */
  readonly isRunning: boolean;
}

/**
 * 同一プロセス内で動くスナップショットワーカーを作る
 *
 * ```ts
 * const worker = createSnapshotWorker({
 *   snapshotRequestStore,
 *   snapshotStore,
 *   handlers: [userRepository, orderRepository],
 * });
 * worker.start();
 * // 終了時
 * await worker.stop();
 * ```
 *
 * - リクエストの集約タイプに対応するハンドラでスナップショットを生成し、`snapshotStore` に保存する
 * - 生成に失敗したリクエスト(ハンドラが無い場合を含む)は `markAsFailed` で記録し、
 *   リトライ上限を超えると DEAD になる
 * - 集約が存在しない場合はスナップショットを作らずに処理済みにする
 *
 * @param options.logger 失敗のログの出力先(既定は `console`)
 * @param options.signal 中断されるとワーカーを止める(移植元で注入する CoroutineScope に当たる)
 */
export function createSnapshotWorker(options: {
  readonly snapshotRequestStore: SnapshotRequestStore;
  readonly snapshotStore: SnapshotStore;
  readonly handlers: readonly SnapshotHandler[];
  readonly config?: Partial<SnapshotWorkerConfig>;
  readonly logger?: Logger;
  readonly signal?: AbortSignal;
}): SnapshotWorker {
  const { snapshotRequestStore, snapshotStore, logger = console } = options;
  const config = { ...DEFAULT_CONFIG, ...options.config };
  const handlers = new Map(options.handlers.map((handler) => [handler.aggregateType, handler]));

  const processOnce = async (): Promise<number> => {
    const requests = await snapshotRequestStore.findPending(config.batchSize);
    let processed = 0;
    for (const request of requests) {
      const handler = handlers.get(request.aggregateType);
      if (handler === undefined) {
        const message = `No SnapshotHandler registered for aggregate type: ${request.aggregateType}`;
        logger.warn(message);
        await snapshotRequestStore.markAsFailed(request.id, message, config.maxRetryCount);
        continue;
      }

      try {
        const snapshot = await handler.generateSnapshot(request.aggregateId);
        if (snapshot !== undefined) await snapshotStore.save(snapshot);
        await snapshotRequestStore.markAsProcessed(request.id);
        processed++;
      } catch (error) {
        if (isRaiseSignal(error)) throw error;
        const message = errorMessage(error);
        logger.error(
          `Failed to generate snapshot for ${request.aggregateType}/${request.aggregateId}: ${message}`,
        );
        await snapshotRequestStore.markAsFailed(request.id, message, config.maxRetryCount);
      }
    }
    return processed;
  };

  const logError = (failure: string) => (error: unknown) =>
    logger.error(`${failure}: ${errorMessage(error)}`);

  const poll = (signal: AbortSignal) =>
    repeatEvery(
      config.pollingInterval,
      signal,
      processOnce,
      logError('Error in snapshot worker polling'),
      {
        immediately: true,
      },
    );

  const cleanup = (signal: AbortSignal) =>
    repeatEvery(
      config.cleanupInterval,
      signal,
      () => snapshotRequestStore.deleteProcessed(new Date(Date.now() - config.retentionPeriod)),
      logError('Error in snapshot request cleanup'),
    );

  const background = createBackground(options.signal);

  return {
    processOnce,
    start: () => {
      if (background.isRunning) {
        logger.warn('SnapshotWorker is already running');
        return;
      }
      background.start([poll, cleanup]);
    },
    stop: () => background.stop(),
    get isRunning() {
      return background.isRunning;
    },
  };
}
