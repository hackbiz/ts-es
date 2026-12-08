// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/command/impl/jdbc/ExposedCommandIdempotencyStore.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/command/impl/jdbc/CommandIdempotencyTable.kt
import type { CommandIdempotencyStore } from '@ts-es/core';
import { timestampParameter } from './columns.ts';
import type { PostgresDatabase } from './database.ts';

/**
 * PostgreSQL の CommandIdempotencyStore を作る
 *
 * 処理済みの commandId を `command_idempotency` の主キーとして記録する。
 * 進行中のトランザクションの中で呼ぶと、そのトランザクションに参加する。
 */
export function createPostgresCommandIdempotencyStore(
  database: PostgresDatabase,
): CommandIdempotencyStore {
  return {
    isProcessed: (commandId) =>
      database.transaction(
        async (tx) =>
          (await tx.query('SELECT 1 FROM command_idempotency WHERE command_id = $1', [commandId]))
            .length > 0,
      ),

    markProcessed: async (commandId) => {
      // upsert により二重記録(主キー重複)でも例外を投げず冪等
      await database.transaction((tx) =>
        tx.query(
          `INSERT INTO command_idempotency (command_id, processed_at) VALUES ($1, $2)
           ON CONFLICT (command_id) DO UPDATE SET processed_at = EXCLUDED.processed_at`,
          [commandId, timestampParameter(new Date())],
        ),
      );
    },
  };
}
