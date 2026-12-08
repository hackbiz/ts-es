// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/store/impl/jdbc/ExposedSnapshotStore.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/store/impl/jdbc/SnapshotTable.kt
import type { SnapshotSerializer, SnapshotStore } from '@ts-es/core';
import { bigintColumn, byteaColumn, timestampParameter } from './columns.ts';
import type { PostgresDatabase } from './database.ts';

/**
 * PostgreSQL の SnapshotStore を作る
 *
 * 集約の状態は `serializer` でバイト列にして `snapshots` に保存する。(aggregate_id, aggregate_type)
 * ごとに1行で、保存は UPSERT。すべての DB アクセスは `database.transaction`(reuse-or-create)で
 * 実行する。
 */
export function createPostgresSnapshotStore(
  database: PostgresDatabase,
  serializer: SnapshotSerializer,
): SnapshotStore {
  return {
    save: async (snapshot) => {
      const state = serializer.serialize(snapshot.state, snapshot.aggregateType);
      await database.transaction((tx) =>
        tx.query(
          `INSERT INTO snapshots (aggregate_id, aggregate_type, "version", "state", created_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (aggregate_id, aggregate_type) DO UPDATE SET
             "version" = EXCLUDED."version",
             "state" = EXCLUDED."state",
             created_at = EXCLUDED.created_at`,
          [
            snapshot.aggregateId,
            snapshot.aggregateType,
            snapshot.version,
            state,
            timestampParameter(snapshot.createdAt),
          ],
        ),
      );
    },

    load: async (aggregateId, aggregateType) => {
      const [row] = await database.transaction((tx) =>
        tx.query<SnapshotRow>(
          `SELECT aggregate_id, aggregate_type, "version", "state",
                  created_at AT TIME ZONE 'UTC' AS created_at
           FROM snapshots WHERE aggregate_id = $1 AND aggregate_type = $2`,
          [aggregateId, aggregateType],
        ),
      );
      if (row === undefined) return undefined;
      return {
        aggregateId: row.aggregate_id,
        aggregateType: row.aggregate_type,
        version: bigintColumn(row.version, 'snapshots.version'),
        state: serializer.deserialize(byteaColumn(row.state), aggregateType),
        createdAt: row.created_at,
      };
    },

    // version 列だけを読み、集約状態のデシリアライズを発生させない
    loadVersion: async (aggregateId, aggregateType) => {
      const [row] = await database.transaction((tx) =>
        tx.query<{ version: string }>(
          'SELECT "version" FROM snapshots WHERE aggregate_id = $1 AND aggregate_type = $2',
          [aggregateId, aggregateType],
        ),
      );
      return row === undefined ? undefined : bigintColumn(row.version, 'snapshots.version');
    },

    delete: async (aggregateId, aggregateType) => {
      await database.transaction((tx) =>
        tx.query('DELETE FROM snapshots WHERE aggregate_id = $1 AND aggregate_type = $2', [
          aggregateId,
          aggregateType,
        ]),
      );
    },

    deleteOlderThan: async (olderThan) => {
      await database.transaction((tx) =>
        tx.query('DELETE FROM snapshots WHERE created_at < $1', [timestampParameter(olderThan)]),
      );
    },
  };
}

type SnapshotRow = {
  readonly aggregate_id: string;
  readonly aggregate_type: string;
  readonly version: string;
  readonly state: Uint8Array;
  readonly created_at: Date;
};
