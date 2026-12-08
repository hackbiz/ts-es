// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/saga/impl/jdbc/ExposedSagaStore.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/saga/impl/jdbc/SagaStateTable.kt
import type { SagaState, SagaStateEnvelope, SagaStateSerializer, SagaStore } from '@ts-es/core';
import { bigintColumn, byteaColumn, timestampParameter } from './columns.ts';
import type { PostgresDatabase } from './database.ts';

/**
 * PostgreSQL の SagaStore を作る
 *
 * - `insert` は `ON CONFLICT DO NOTHING`(主キー)で、開始イベントの再配信による既存の Saga の上書きを
 *   DB で防ぐ
 * - `update` はバージョンを条件にした UPDATE による楽観ロック
 * - `updateWithCommands` は状態の更新とコマンドの保存を 1 トランザクションで行う。コマンドストアの
 *   `saveAll` はトランザクションを reuse して参加するため、**同じ `database` から作った
 *   コマンドストア**(`createPostgresSagaCommandStore(database)`)を渡すこと
 *
 * 状態の直列化は `serializer` が担い、`data` 列(bytea)に保存する。
 */
export function createPostgresSagaStore(
  database: PostgresDatabase,
  serializer: SagaStateSerializer,
): SagaStore {
  const toEnvelope = (row: SagaStateRow, sagaType: string): SagaStateEnvelope => ({
    state: serializer.deserialize(byteaColumn(row.data), sagaType),
    version: bigintColumn(row.version, 'saga_states.version'),
  });

  const update = async (sagaType: string, state: SagaState, expectedVersion: number) => {
    const data = serializer.serialize(state, sagaType);
    const rows = await database.transaction((tx) =>
      tx.query(
        `UPDATE saga_states SET status = $4, current_step = $5, "data" = $6, timeout_at = $7,
                                correlation_id = $8, updated_at = $9, "version" = $3 + 1
         WHERE saga_id = $1 AND saga_type = $2 AND "version" = $3
         RETURNING saga_id`,
        [
          state.sagaId,
          sagaType,
          expectedVersion,
          state.status,
          state.currentStep,
          data,
          state.timeoutAt === undefined ? null : timestampParameter(state.timeoutAt),
          state.correlationId ?? null,
          timestampParameter(new Date()),
        ],
      ),
    );
    return rows.length > 0;
  };

  const select = async (sagaType: string, where: string, values: readonly unknown[]) => {
    const rows = await database.transaction((tx) =>
      tx.query<SagaStateRow>(
        `SELECT "data", "version" FROM saga_states WHERE saga_type = $1 AND ${where}`,
        [sagaType, ...values],
      ),
    );
    return rows.map((row) => toEnvelope(row, sagaType));
  };

  const single = async (sagaType: string, where: string, values: readonly unknown[]) => {
    const envelopes = await select(sagaType, where, values);
    if (envelopes.length > 1) {
      throw new Error(`saga_states に ${sagaType} の行が複数あります(${where}: ${values.join()})`);
    }
    return envelopes[0];
  };

  return {
    insert: async (sagaType, state) => {
      const data = serializer.serialize(state, sagaType);
      const rows = await database.transaction((tx) =>
        tx.query(
          `INSERT INTO saga_states (saga_id, saga_type, status, current_step, "data", started_at,
                                    timeout_at, correlation_id, updated_at, "version")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1)
           ON CONFLICT (saga_id, saga_type) DO NOTHING
           RETURNING saga_id`,
          [
            state.sagaId,
            sagaType,
            state.status,
            state.currentStep,
            data,
            timestampParameter(state.startedAt),
            state.timeoutAt === undefined ? null : timestampParameter(state.timeoutAt),
            state.correlationId ?? null,
            timestampParameter(new Date()),
          ],
        ),
      );
      return rows.length > 0;
    },

    update,

    updateWithCommands: (sagaType, state, expectedVersion, commands, commandStore) =>
      // update / saveAll の database.transaction は reuse でこのトランザクションに参加する
      database.transaction(async () => {
        const updated = await update(sagaType, state, expectedVersion);
        if (updated && commands.length > 0) await commandStore.saveAll(commands);
        return updated;
      }),

    load: (sagaType, sagaId) => single(sagaType, 'saga_id = $2', [sagaId]),

    delete: async (sagaType, sagaId) => {
      await database.transaction((tx) =>
        tx.query('DELETE FROM saga_states WHERE saga_id = $1 AND saga_type = $2', [
          sagaId,
          sagaType,
        ]),
      );
    },

    findByStatus: (sagaType, status) => select(sagaType, 'status = $2', [status]),

    findTimedOut: (sagaType) =>
      select(sagaType, `timeout_at < $2 AND status NOT IN ('COMPLETED', 'FAILED', 'TIMED_OUT')`, [
        timestampParameter(new Date()),
      ]),

    findByCorrelationId: (sagaType, correlationId) =>
      single(sagaType, 'correlation_id = $2', [correlationId]),
  };
}

type SagaStateRow = {
  readonly data: Uint8Array;
  readonly version: string;
};
