// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/projection/impl/jdbc/ExposedProjectionCheckpoint.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/projection/impl/jdbc/ProjectionCheckpointTable.kt
import type { ProjectionCheckpoint } from '@ts-es/core';
import { bigintColumn, timestampParameter } from './columns.ts';
import type { PostgresDatabase } from './database.ts';

/**
 * PostgreSQL の ProjectionCheckpoint を作る
 *
 * `projection_checkpoints` に Projector ごとに1行で記録する(保存は UPSERT)。
 * すべての DB アクセスは `database.transaction`(reuse-or-create)で行うため、
 * 読み取りモデルの更新と同じトランザクションでチェックポイントを保存できる。
 */
export function createPostgresProjectionCheckpoint(
  database: PostgresDatabase,
): ProjectionCheckpoint {
  return {
    getLastProcessedPosition: async (projectorId) => {
      const rows = await database.transaction((tx) =>
        tx.query<{ readonly last_position: string }>(
          'SELECT last_position FROM projection_checkpoints WHERE projector_id = $1',
          [projectorId],
        ),
      );
      const row = rows[0];
      return row === undefined
        ? 0
        : bigintColumn(row.last_position, 'projection_checkpoints.last_position');
    },

    saveCheckpoint: async (projectorId, position) => {
      await database.transaction((tx) =>
        tx.query(
          `INSERT INTO projection_checkpoints (projector_id, last_position, updated_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (projector_id) DO UPDATE SET
             last_position = EXCLUDED.last_position,
             updated_at = EXCLUDED.updated_at`,
          [projectorId, position, timestampParameter(new Date())],
        ),
      );
    },

    deleteCheckpoint: async (projectorId) => {
      await database.transaction((tx) =>
        tx.query('DELETE FROM projection_checkpoints WHERE projector_id = $1', [projectorId]),
      );
    },

    getAllCheckpoints: async () => {
      const rows = await database.transaction((tx) =>
        tx.query<{ readonly projector_id: string; readonly last_position: string }>(
          'SELECT projector_id, last_position FROM projection_checkpoints',
        ),
      );
      return new Map(
        rows.map((row) => [
          row.projector_id,
          bigintColumn(row.last_position, 'projection_checkpoints.last_position'),
        ]),
      );
    },
  };
}
