// 移植元:
// - framework/src/jvmMain/kotlin/com/oghrk/es/store/snapshot/SnapshotRequest.kt
// - framework/src/jvmMain/kotlin/com/oghrk/es/store/snapshot/SnapshotRequestStore.kt
import { generateUuidV7 } from '../../aggregate/aggregate-id.ts';

/**
 * スナップショットリクエストのステータス
 *
 * 遷移: PENDING → PROCESSED(生成成功)/ PENDING → DEAD(リトライ上限超過)。
 * 一時的な失敗では PENDING のまま retryCount が増え、次回のポーリングで再試行される。
 * DEAD は自動では再試行されない。
 */
export type SnapshotRequestStatus = 'PENDING' | 'PROCESSED' | 'DEAD';

/**
 * スナップショット生成リクエスト
 *
 * 集約の保存時に記録され、{@link SnapshotWorker} が消費する。(aggregateId, aggregateType) で
 * UPSERT されるため、同じ集約のリクエストは常に最新のもので上書きされる。
 */
export type SnapshotRequest = {
  readonly id: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly aggregateVersion: number;
  readonly status: SnapshotRequestStatus;
  readonly retryCount: number;
  readonly createdAt: Date;
  readonly processedAt?: Date;
  readonly errorMessage?: string;
};

/**
 * スナップショットリクエストを作る
 *
 * 省略した項目の既定値: id は UUIDv7、status は PENDING、retryCount は 0、createdAt は現在時刻。
 */
export function snapshotRequest(
  init: Pick<SnapshotRequest, 'aggregateId' | 'aggregateType' | 'aggregateVersion'> &
    Partial<SnapshotRequest>,
): SnapshotRequest {
  return {
    ...init,
    id: init.id ?? generateUuidV7(),
    status: init.status ?? 'PENDING',
    retryCount: init.retryCount ?? 0,
    createdAt: init.createdAt ?? new Date(),
  };
}

/** スナップショットリクエストストア。(aggregateId, aggregateType) をキーにした UPSERT で重複排除する */
export interface SnapshotRequestStore {
  /**
   * リクエストを保存する(UPSERT)
   *
   * 同じ (aggregateId, aggregateType) があれば、このリクエストで上書きする(retryCount・processedAt・
   * errorMessage もリセットする)。
   */
  save(request: SnapshotRequest): Promise<void>;
  /** PENDING のリクエストを作成順に取得する(既定は 50 件まで) */
  findPending(limit?: number): Promise<readonly SnapshotRequest[]>;
  /** リクエストを処理済み(PROCESSED)にする */
  markAsProcessed(id: string): Promise<void>;
  /**
   * リクエストの失敗を記録する
   *
   * retryCount を増やし、ステータスは PENDING のまま(次回のポーリングで再試行される)。
   * 増やした後の retryCount が `maxRetryCount`(既定は 3)を超えたら DEAD にする。
   */
  markAsFailed(id: string, errorMessage: string, maxRetryCount?: number): Promise<void>;
  /** 指定時刻より前に処理済みになったリクエストを削除する */
  deleteProcessed(olderThan: Date): Promise<void>;
}
