// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/store/impl/jdbc/ExposedSnapshotRequestStore.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/store/impl/jdbc/SnapshotRequestTable.kt
import type { SnapshotRequest, SnapshotRequestStatus, SnapshotRequestStore } from '@ts-es/core';
import { bigintColumn, timestampParameter } from './columns.ts';
import type { PostgresDatabase } from './database.ts';

/**
 * PostgreSQL の SnapshotRequestStore を作る
 *
 * `snapshot_requests` に (aggregate_id, aggregate_type) ごとに1行で記録する(保存は UPSERT)。
 * すべての DB アクセスは `database.transaction`(reuse-or-create)で実行する。
 */
export function createPostgresSnapshotRequestStore(
  database: PostgresDatabase,
): SnapshotRequestStore {
  return {
    save: async (request) => {
      await database.transaction((tx) =>
        tx.query(
          `INSERT INTO snapshot_requests (id, aggregate_id, aggregate_type, aggregate_version, status,
                                          retry_count, created_at, processed_at, error_message)
           VALUES ($1, $2, $3, $4, $5, 0, $6, NULL, NULL)
           ON CONFLICT (aggregate_id, aggregate_type) DO UPDATE SET
             id = EXCLUDED.id,
             aggregate_version = EXCLUDED.aggregate_version,
             status = EXCLUDED.status,
             retry_count = 0,
             created_at = EXCLUDED.created_at,
             processed_at = NULL,
             error_message = NULL`,
          [
            request.id,
            request.aggregateId,
            request.aggregateType,
            request.aggregateVersion,
            request.status,
            timestampParameter(request.createdAt),
          ],
        ),
      );
    },

    findPending: async (limit = 50) => {
      const rows = await database.transaction((tx) =>
        tx.query<SnapshotRequestRow>(
          `SELECT id, aggregate_id, aggregate_type, aggregate_version, status, retry_count,
                  created_at AT TIME ZONE 'UTC' AS created_at,
                  processed_at AT TIME ZONE 'UTC' AS processed_at,
                  error_message
           FROM snapshot_requests WHERE status = 'PENDING' ORDER BY created_at LIMIT $1`,
          [limit],
        ),
      );
      return rows.map(toSnapshotRequest);
    },

    markAsProcessed: async (id) => {
      await database.transaction((tx) =>
        tx.query(
          `UPDATE snapshot_requests SET status = 'PROCESSED', processed_at = $2 WHERE id = $1`,
          [id, timestampParameter(new Date())],
        ),
      );
    },

    markAsFailed: async (id, errorMessage, maxRetryCount = 3) => {
      await database.transaction(async (tx) => {
        // retry_count は単一の UPDATE の式で増やす(読んでから更新するレースを防ぐ)。
        // ステータスは PENDING のまま = 次回のポーリングでリトライされる
        await tx.query(
          `UPDATE snapshot_requests SET retry_count = retry_count + 1, error_message = $2
           WHERE id = $1 AND status = 'PENDING'`,
          [id, errorMessage],
        );
        // リトライ上限を超えたら DEAD(恒久失敗)にする
        await tx.query(
          `UPDATE snapshot_requests SET status = 'DEAD'
           WHERE id = $1 AND status = 'PENDING' AND retry_count > $2`,
          [id, maxRetryCount],
        );
      });
    },

    deleteProcessed: async (olderThan) => {
      await database.transaction((tx) =>
        tx.query(`DELETE FROM snapshot_requests WHERE status = 'PROCESSED' AND processed_at < $1`, [
          timestampParameter(olderThan),
        ]),
      );
    },
  };
}

type SnapshotRequestRow = {
  readonly id: string;
  readonly aggregate_id: string;
  readonly aggregate_type: string;
  readonly aggregate_version: string;
  readonly status: string;
  readonly retry_count: number;
  readonly created_at: Date;
  readonly processed_at: Date | null;
  readonly error_message: string | null;
};

const STATUSES: readonly string[] = [
  'PENDING',
  'PROCESSED',
  'DEAD',
] satisfies readonly SnapshotRequestStatus[];

function isSnapshotRequestStatus(status: string): status is SnapshotRequestStatus {
  return STATUSES.includes(status);
}

function toSnapshotRequest(row: SnapshotRequestRow): SnapshotRequest {
  if (!isSnapshotRequestStatus(row.status)) {
    throw new Error(`snapshot_requests.status の値が不正です: ${row.status}`);
  }
  return {
    id: row.id,
    aggregateId: row.aggregate_id,
    aggregateType: row.aggregate_type,
    aggregateVersion: bigintColumn(row.aggregate_version, 'snapshot_requests.aggregate_version'),
    status: row.status,
    retryCount: row.retry_count,
    createdAt: row.created_at,
    ...(row.processed_at !== null && { processedAt: row.processed_at }),
    ...(row.error_message !== null && { errorMessage: row.error_message }),
  };
}
