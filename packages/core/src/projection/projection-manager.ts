// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/projection/ProjectionManager.kt
// (移植元が受け取る eventSerializer は使われていないため受け取らない)
import { type Background, createBackground, sleep } from '../internal/background.ts';
import { errorMessage, type Logger } from '../logger.ts';
import type { EventStore } from '../store/event-store.ts';
import type { ProjectionCheckpoint } from './projection-checkpoint.ts';
import type { StoredEventProjector } from './projector.ts';

/** ProjectionManager の設定 */
export type ProjectionManagerConfig = {
  /** 1回に読むイベント数(既定は 100) */
  readonly batchSize: number;
  /** 追跡でのポーリング間隔(ミリ秒。既定は 100) */
  readonly pollingInterval: number;
  /** キャッチアップとリビルドでチェックポイントを保存する間隔(イベント数。既定は 100) */
  readonly checkpointInterval: number;
};

/** プロジェクションの状態 */
export type ProjectionStatus = {
  readonly projectorId: string;
  readonly lastPosition: number;
  readonly isTracking: boolean;
};

/** リードモデルの投影(リビルド・キャッチアップ・追跡)を管理する */
export interface ProjectionManager {
  /**
   * Projector をリビルドする。`reset` を呼び、チェックポイントを削除してから投影し直す
   *
   * @param fromPosition このポジションより後のイベントから投影する(既定は 0 = 最初から)
   */
  rebuild(projectorId: string, fromPosition?: number): Promise<void>;
  /** Projector をチェックポイントから最新のイベントまで追いつかせる */
  catchUp(projectorId: string): Promise<void>;
  /** すべての Projector をキャッチアップする */
  catchUpAll(): Promise<void>;
  /** Projector の追跡(バックグラウンドでのポーリング)を開始する */
  startTracking(projectorId: string): void;
  /** Projector の追跡を停止する。処理中のバッチがあれば、その完了を待つ */
  stopTracking(projectorId: string): Promise<void>;
  /** 登録済みのすべての Projector の追跡を開始する */
  startAllTracking(): void;
  /** すべての追跡を停止する。処理中のバッチがあれば、その完了を待つ */
  stopAllTracking(): Promise<void>;
  /** 各 Projector の状態 */
  getProjectionStatus(): Promise<readonly ProjectionStatus[]>;
}

/** 追跡でエラーが起きたときに再試行するまでの待ち時間(ミリ秒) */
const TRACKING_ERROR_DELAY = 1000;

/**
 * ProjectionManager を作る
 *
 * ```ts
 * const projectionManager = createProjectionManager({ eventStore, checkpoint, projectors: [userProjector] });
 * await projectionManager.catchUpAll();
 * projectionManager.startAllTracking();
 * // 終了時
 * await projectionManager.stopAllTracking();
 * ```
 *
 * - イベントはグローバルポジション順に読み、`canHandle` が true のイベントだけを投影する。
 *   投影しないイベントでもポジションは進める
 * - 存在しない Projector ID を指定すると例外を投げる
 * - 投影の失敗はキャッチアップとリビルドでは例外として伝わり、追跡ではログに出して再試行する
 *
 * イベントは at-least-once で投影される(チェックポイントの保存前に失敗すると再投影される)ため、
 * Projector は同じイベントを再び投影しても安全にすること。
 *
 * @param options.logger 失敗のログの出力先(既定は `console`)
 * @param options.signal 中断されると追跡を止める(移植元で注入する CoroutineScope に当たる)
 */
export function createProjectionManager(options: {
  readonly eventStore: EventStore;
  readonly checkpoint: ProjectionCheckpoint;
  readonly projectors: readonly StoredEventProjector[];
  readonly config?: Partial<ProjectionManagerConfig>;
  readonly logger?: Logger;
  readonly signal?: AbortSignal;
}): ProjectionManager {
  const { eventStore, checkpoint, projectors, logger = console } = options;
  const config: ProjectionManagerConfig = {
    batchSize: 100,
    pollingInterval: 100,
    checkpointInterval: 100,
    ...options.config,
  };
  const projectorById = new Map(projectors.map((projector) => [projector.projectorId, projector]));
  const trackers = new Map<string, Background>();

  const projectorOf = (projectorId: string) => {
    const projector = projectorById.get(projectorId);
    if (projector === undefined) throw new Error(`Projector not found: ${projectorId}`);
    return projector;
  };

  const processEvents = async (projector: StoredEventProjector, fromPosition: number) => {
    let currentPosition = fromPosition;
    let processedCount = 0;
    for (;;) {
      const events = await eventStore.findAll(currentPosition, config.batchSize);
      if (events.length === 0) break;
      for (const event of events) {
        if (projector.canHandle(event)) await projector.project(event);
        currentPosition = event.globalPosition;
        processedCount++;
        // 定期的にチェックポイントを保存する
        if (processedCount % config.checkpointInterval === 0) {
          await checkpoint.saveCheckpoint(projector.projectorId, currentPosition);
        }
      }
    }
    // 最後のチェックポイントを保存する
    await checkpoint.saveCheckpoint(projector.projectorId, currentPosition);
  };

  /** 1 バッチを投影し、投影したイベント数を返す */
  const processEventsBatch = async (projector: StoredEventProjector) => {
    const fromPosition = await checkpoint.getLastProcessedPosition(projector.projectorId);
    const events = await eventStore.findAll(fromPosition, config.batchSize);
    let lastPosition = fromPosition;
    for (const event of events) {
      if (projector.canHandle(event)) await projector.project(event);
      lastPosition = event.globalPosition;
    }
    if (events.length > 0) await checkpoint.saveCheckpoint(projector.projectorId, lastPosition);
    return events.length;
  };

  const track = (projector: StoredEventProjector) => async (signal: AbortSignal) => {
    while (!signal.aborted) {
      try {
        // 読み残しがあれば待たずに続ける
        if ((await processEventsBatch(projector)) === 0) {
          await sleep(config.pollingInterval, signal);
        }
      } catch (error) {
        logger.error(`Error tracking projector ${projector.projectorId}: ${errorMessage(error)}`);
        await sleep(TRACKING_ERROR_DELAY, signal);
      }
    }
  };

  const catchUp = async (projectorId: string) => {
    const projector = projectorOf(projectorId);
    await processEvents(projector, await checkpoint.getLastProcessedPosition(projectorId));
  };

  const startTracking = (projectorId: string) => {
    const projector = projectorOf(projectorId);
    if (trackers.has(projectorId)) {
      logger.warn(`Projector ${projectorId} is already being tracked`);
      return;
    }
    const tracker = createBackground(options.signal);
    tracker.start([track(projector)]);
    trackers.set(projectorId, tracker);
  };

  const stopTracking = async (projectorId: string) => {
    const tracker = trackers.get(projectorId);
    trackers.delete(projectorId);
    await tracker?.stop();
  };

  return {
    rebuild: async (projectorId, fromPosition = 0) => {
      const projector = projectorOf(projectorId);
      await projector.reset();
      await checkpoint.deleteCheckpoint(projectorId);
      await processEvents(projector, fromPosition);
    },
    catchUp,
    catchUpAll: async () => {
      for (const projector of projectors) await catchUp(projector.projectorId);
    },
    startTracking,
    stopTracking,
    startAllTracking: () => {
      for (const projector of projectors) startTracking(projector.projectorId);
    },
    stopAllTracking: async () => {
      await Promise.all([...trackers.keys()].map(stopTracking));
    },
    getProjectionStatus: async () => {
      const checkpoints = await checkpoint.getAllCheckpoints();
      return projectors.map((projector) => ({
        projectorId: projector.projectorId,
        lastPosition: checkpoints.get(projector.projectorId) ?? 0,
        isTracking: trackers.get(projector.projectorId)?.isRunning ?? false,
      }));
    },
  };
}
