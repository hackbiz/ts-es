// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/store/snapshot/SnapshotHandler.kt
import type { AggregateSnapshot } from '../snapshot-store.ts';

/**
 * スナップショット生成ハンドラ
 *
 * 集約タイプごとに用意し、{@link SnapshotWorker} に登録する。
 * `createSnapshotAwareRepository` が返すリポジトリはこのインターフェースを満たす。
 */
export interface SnapshotHandler {
  /** 対象の集約タイプ */
  readonly aggregateType: string;
  /**
   * 集約を復元してスナップショットを生成する。集約が存在しなければ undefined
   *
   * 復元に失敗した場合は例外を投げる(ワーカーがリトライと失敗の記録を行う)。
   */
  generateSnapshot(aggregateId: string): Promise<AggregateSnapshot<unknown> | undefined>;
}
