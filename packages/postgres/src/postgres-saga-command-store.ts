// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/saga/impl/jdbc/ExposedSagaCommandStore.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/saga/impl/jdbc/SagaPendingCommandTable.kt
import type { PendingSagaCommand, PendingSagaCommandStatus, SagaCommandStore } from '@ts-es/core';
import { byteaColumn, timestampParameter } from './columns.ts';
import type { PostgresDatabase } from './database.ts';

/**
 * PostgreSQL の SagaCommandStore を作る
 *
 * `saga_pending_commands` に保存し、seq(BIGSERIAL)の順に取り出す。すべての DB アクセスは
 * `database.transaction`(reuse-or-create)で行うため、`createPostgresSagaStore` の
 * `updateWithCommands` から呼ばれると Saga の状態の更新と同じトランザクションに参加する。
 */
export function createPostgresSagaCommandStore(database: PostgresDatabase): SagaCommandStore {
  return {
    saveAll: async (commands) => {
      await database.transaction(async (tx) => {
        // 作成順に seq を採番させるため、1件ずつ順に挿入する
        for (const command of commands) {
          await tx.query(
            `INSERT INTO saga_pending_commands (id, saga_type, saga_id, command_type, command_id,
                                                payload, status, retry_count, created_at,
                                                processed_at, error_message)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              command.id,
              command.sagaType,
              command.sagaId,
              command.commandType,
              command.commandId,
              command.payload,
              command.status,
              command.retryCount,
              timestampParameter(command.createdAt),
              command.processedAt === undefined ? null : timestampParameter(command.processedAt),
              command.errorMessage ?? null,
            ],
          );
        }
      });
    },

    findPending: async (limit = 50) => {
      const rows = await database.transaction((tx) =>
        tx.query<PendingSagaCommandRow>(
          `SELECT id, saga_type, saga_id, command_type, command_id, payload, status, retry_count,
                  created_at AT TIME ZONE 'UTC' AS created_at,
                  processed_at AT TIME ZONE 'UTC' AS processed_at,
                  error_message
           FROM saga_pending_commands WHERE status = 'PENDING' ORDER BY seq LIMIT $1`,
          [limit],
        ),
      );
      return rows.map(toPendingSagaCommand);
    },

    markAsProcessed: async (id) => {
      await database.transaction((tx) =>
        tx.query(
          `UPDATE saga_pending_commands SET status = 'PROCESSED', processed_at = $2 WHERE id = $1`,
          [id, timestampParameter(new Date())],
        ),
      );
    },

    markAsFailed: (id, errorMessage, maxRetryCount) =>
      database.transaction(async (tx) => {
        // retry_count は単一の UPDATE の式で増やす(読んでから更新するレースを防ぐ)。
        // 増やした後の retry_count が上限を超えたら DEAD(恒久失敗)にする
        const updated = await tx.query<{ readonly status: string }>(
          `UPDATE saga_pending_commands SET
             retry_count = retry_count + 1,
             error_message = $2,
             status = CASE WHEN retry_count + 1 > $3 THEN 'DEAD' ELSE 'PENDING' END
           WHERE id = $1 AND status = 'PENDING'
           RETURNING status`,
          [id, errorMessage, maxRetryCount],
        );
        const current =
          updated[0] ??
          (
            await tx.query<{ readonly status: string }>(
              'SELECT status FROM saga_pending_commands WHERE id = $1',
              [id],
            )
          )[0];
        if (current === undefined) throw new Error(`Pending saga command not found: ${id}`);
        return toStatus(current.status);
      }),

    deleteProcessed: async (olderThan) => {
      await database.transaction((tx) =>
        tx.query(
          `DELETE FROM saga_pending_commands WHERE status = 'PROCESSED' AND processed_at < $1`,
          [timestampParameter(olderThan)],
        ),
      );
    },
  };
}

type PendingSagaCommandRow = {
  readonly id: string;
  readonly saga_type: string;
  readonly saga_id: string;
  readonly command_type: string;
  readonly command_id: string;
  readonly payload: Uint8Array;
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
] satisfies readonly PendingSagaCommandStatus[];

function isPendingSagaCommandStatus(status: string): status is PendingSagaCommandStatus {
  return STATUSES.includes(status);
}

function toStatus(status: string): PendingSagaCommandStatus {
  if (!isPendingSagaCommandStatus(status)) {
    throw new Error(`saga_pending_commands.status の値が不正です: ${status}`);
  }
  return status;
}

function toPendingSagaCommand(row: PendingSagaCommandRow): PendingSagaCommand {
  return {
    id: row.id,
    sagaType: row.saga_type,
    sagaId: row.saga_id,
    commandType: row.command_type,
    commandId: row.command_id,
    payload: byteaColumn(row.payload),
    status: toStatus(row.status),
    retryCount: row.retry_count,
    createdAt: row.created_at,
    ...(row.processed_at !== null && { processedAt: row.processed_at }),
    ...(row.error_message !== null && { errorMessage: row.error_message }),
  };
}
