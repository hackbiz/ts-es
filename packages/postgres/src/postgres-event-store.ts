// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/store/impl/jdbc/ExposedEventStore.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/store/impl/jdbc/EventSequenceTable.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/store/impl/jdbc/EventTable.kt
import type {
  EventEnvelope,
  EventSerializer,
  EventStore,
  OptimisticLockError,
  Raise,
  StoredEvent,
} from '@ts-es/core';
import { bigintColumn, byteaColumn, timestampParameter } from './columns.ts';
import type { PostgresDatabase, Transaction } from './database.ts';

/**
 * PostgreSQL の EventStore を作る
 *
 * すべての DB アクセスは `database.transaction`(reuse-or-create)で実行する。進行中の
 * トランザクションの中で呼ぶと、そのトランザクションに参加する。
 *
 * globalPosition は `event_global_sequence`(1 行カウンタ)で DB 採番する。採番 UPDATE の
 * 行ロックがコミットまで保持されるため append のコミットは直列化され、複数インスタンスでも
 * position の重複・コミット順の逆転(プロジェクションの読み飛ばし)が起きない。
 *
 * スキーマは同梱のマイグレーション SQL(`@ts-es/postgres/migrations/V1__es_baseline.sql`)で作る。
 */
export function createPostgresEventStore(
  database: PostgresDatabase,
  serializer: EventSerializer,
): EventStore {
  const read = (sql: string, values: readonly unknown[]) =>
    database.transaction(async (tx) => (await tx.query<EventRow>(sql, values)).map(toStoredEvent));

  const appendInTransaction = async (
    raise: Raise<OptimisticLockError>,
    tx: Transaction,
    aggregateId: string,
    aggregateType: string,
    envelopes: readonly EventEnvelope[],
    expectedVersion: number,
  ) => {
    // 最初に globalPosition を採番する。カウンタ行のロックがコミットまで保持されるため
    // append 全体(バージョンチェックを含む)がインスタンス横断で直列化され、
    // 楽観ロックの事前チェックがレースフリーになる
    const firstPosition = await nextGlobalPositions(tx, envelopes.length);

    const currentVersion = await aggregateVersion(tx, aggregateId);
    if (currentVersion !== expectedVersion) {
      // raise はこのトランザクションをロールバックして呼び出し側へ伝わる
      raise({
        type: 'OptimisticLockError',
        aggregateId,
        expectedVersion,
        actualVersion: currentVersion,
      });
    }

    const storedEvents = envelopes.map(
      (envelope, index): StoredEvent => ({
        eventId: envelope.eventId,
        aggregateId,
        aggregateType,
        eventType: envelope.payload.type,
        payload: serializer.serialize(envelope.payload),
        metadata: serializer.serializeMetadata(envelope.metadata),
        occurredAt: envelope.occurredAt,
        globalPosition: firstPosition + index,
        aggregateVersion: expectedVersion + index + 1,
        schemaVersion: serializer.currentSchemaVersion(envelope.payload.type),
      }),
    );
    for (const event of storedEvents) {
      await tx.query(
        `INSERT INTO events (event_id, aggregate_id, aggregate_type, event_type, payload, metadata,
                             occurred_at, global_position, aggregate_version, event_schema_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          event.eventId,
          event.aggregateId,
          event.aggregateType,
          event.eventType,
          event.payload,
          event.metadata,
          timestampParameter(event.occurredAt),
          event.globalPosition,
          event.aggregateVersion,
          event.schemaVersion,
        ],
      );
    }

    return {
      newVersion: expectedVersion + storedEvents.length,
      globalPosition: firstPosition + storedEvents.length - 1,
      storedEvents,
    };
  };

  return {
    append: async (raise, aggregateId, aggregateType, envelopes, expectedVersion) => {
      if (envelopes.length === 0) {
        // 何も保存しない場合の globalPosition は意味を持たないため 0 を返す
        return { newVersion: expectedVersion, globalPosition: 0, storedEvents: [] };
      }

      try {
        return await database.transaction((tx) =>
          appendInTransaction(raise, tx, aggregateId, aggregateType, envelopes, expectedVersion),
        );
      } catch (error) {
        // 事前バージョンチェックをすり抜けたレース(同時 append)は
        // idx_events_aggregate_version のユニーク制約違反として現れる。
        // Raise<OptimisticLockError> の契約を全経路で成立させるためここで翻訳する。
        // raise のシグナルを含め、それ以外はそのまま投げ直す
        if (!isAggregateVersionConflict(error)) throw error;
        // 進行中のトランザクションは中断済みのため、新しいトランザクションで実際のバージョンを取得する
        const actualVersion = await database.transaction(
          (tx) => aggregateVersion(tx, aggregateId),
          { topLevel: true },
        );
        return raise({ type: 'OptimisticLockError', aggregateId, expectedVersion, actualVersion });
      }
    },

    getAggregateVersion: (aggregateId) =>
      database.transaction((tx) => aggregateVersion(tx, aggregateId)),

    findByAggregateId: (aggregateId, fromVersion = 0) =>
      read(
        `${SELECT_EVENTS} WHERE aggregate_id = $1 AND aggregate_version > $2
         ORDER BY aggregate_version`,
        [aggregateId, fromVersion],
      ),

    findAll: (fromPosition = 0, limit = 1000) =>
      read(`${SELECT_EVENTS} WHERE global_position > $1 ORDER BY global_position LIMIT $2`, [
        fromPosition,
        limit,
      ]),

    findByAggregateType: (aggregateType, fromPosition = 0, limit = 1000) =>
      read(
        `${SELECT_EVENTS} WHERE aggregate_type = $1 AND global_position > $2
         ORDER BY global_position LIMIT $3`,
        [aggregateType, fromPosition, limit],
      ),

    getLatestGlobalPosition: () =>
      database.transaction(async (tx) => {
        const [row] = await tx.query<{ position: string | null }>(
          'SELECT MAX(global_position) AS position FROM events',
        );
        return bigintColumn(row?.position ?? null, 'events.global_position');
      }),

    findByAggregateIdUntil: (aggregateId, until) =>
      read(
        `${SELECT_EVENTS} WHERE aggregate_id = $1 AND occurred_at <= $2 ORDER BY aggregate_version`,
        [aggregateId, timestampParameter(until)],
      ),

    findByAggregateIdUntilVersion: (aggregateId, untilVersion) =>
      read(
        `${SELECT_EVENTS} WHERE aggregate_id = $1 AND aggregate_version <= $2
         ORDER BY aggregate_version`,
        [aggregateId, untilVersion],
      ),
  };
}

/**
 * `count` 個の globalPosition を確保し、先頭の値を返す
 *
 * 獲得した行ロックはコミットまで保持される。採番行が存在しない場合は
 * events.global_position の最大値でシードする(ON CONFLICT DO NOTHING のため並行実行しても安全)。
 */
async function nextGlobalPositions(tx: Transaction, count: number): Promise<number> {
  const increment = () =>
    tx.query<{ value: string }>(
      'UPDATE event_global_sequence SET "value" = "value" + $1 WHERE id = 0 RETURNING "value"',
      [count],
    );

  let [row] = await increment();
  if (row === undefined) {
    await tx.query(
      `INSERT INTO event_global_sequence (id, "value")
       SELECT 0, COALESCE(MAX(global_position), 0) FROM events
       ON CONFLICT (id) DO NOTHING`,
    );
    [row] = await increment();
    if (row === undefined) {
      throw new Error('event_global_sequence の採番行を初期化できませんでした');
    }
  }
  return bigintColumn(row.value, 'event_global_sequence.value') - count + 1;
}

async function aggregateVersion(tx: Transaction, aggregateId: string): Promise<number> {
  const [row] = await tx.query<{ version: string | null }>(
    'SELECT MAX(aggregate_version) AS version FROM events WHERE aggregate_id = $1',
    [aggregateId],
  );
  return bigintColumn(row?.version ?? null, 'events.aggregate_version');
}

/** PostgreSQL の unique_violation */
const UNIQUE_VIOLATION = '23505';

/** 集約バージョンのユニーク制約(idx_events_aggregate_version)違反かどうか */
function isAggregateVersionConflict(error: unknown): boolean {
  // pg が複数インストールされていても判定できるよう、DatabaseError の instanceof ではなく
  // エラーコードと制約名で判定する
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === UNIQUE_VIOLATION &&
    'constraint' in error &&
    error.constraint === 'idx_events_aggregate_version'
  );
}

const SELECT_EVENTS = `
  SELECT event_id, aggregate_id, aggregate_type, event_type, payload, metadata,
         occurred_at AT TIME ZONE 'UTC' AS occurred_at,
         global_position, aggregate_version, event_schema_version
  FROM events`;

type EventRow = {
  readonly event_id: string;
  readonly aggregate_id: string;
  readonly aggregate_type: string;
  readonly event_type: string;
  readonly payload: Uint8Array;
  readonly metadata: Uint8Array;
  readonly occurred_at: Date;
  readonly global_position: string;
  readonly aggregate_version: string;
  readonly event_schema_version: number;
};

const toStoredEvent = (row: EventRow): StoredEvent => ({
  eventId: row.event_id,
  aggregateId: row.aggregate_id,
  aggregateType: row.aggregate_type,
  eventType: row.event_type,
  payload: byteaColumn(row.payload),
  metadata: byteaColumn(row.metadata),
  occurredAt: row.occurred_at,
  globalPosition: bigintColumn(row.global_position, 'events.global_position'),
  aggregateVersion: bigintColumn(row.aggregate_version, 'events.aggregate_version'),
  schemaVersion: row.event_schema_version,
});
