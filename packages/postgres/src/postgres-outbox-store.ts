// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/messaging/outbox/ExposedOutboxStore.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/messaging/outbox/OutboxTable.kt
import type { OutboxEntry, OutboxStatus, OutboxStore } from '@ts-es/core';
import { bigintColumn, byteaColumn, timestampParameter } from './columns.ts';
import type { PostgresDatabase, Transaction } from './database.ts';

const COLUMNS = `seq, id, aggregate_id, aggregate_type, event_type, payload, metadata, topic, partition_key,
  status, retry_count,
  created_at AT TIME ZONE 'UTC' AS created_at,
  processed_at AT TIME ZONE 'UTC' AS processed_at,
  error_message,
  next_retry_at AT TIME ZONE 'UTC' AS next_retry_at,
  claimed_by,
  claimed_until AT TIME ZONE 'UTC' AS claimed_until`;

/** クレームを直列化するアドバイザリロックのキー(任意の定数) */
const CLAIM_LOCK_KEY = 0x7473_6573_6f62;

/**
 * PostgreSQL の OutboxStore を作る
 *
 * seq は DB(BIGSERIAL)が採番する。`claimPending` はトランザクションのアドバイザリロックで
 * クレーム同士を直列化してから、`FOR UPDATE SKIP LOCKED` で候補を選んで UPDATE する。
 * 移植元は直列化しないが、それでは並行するクレームが互いの未コミットのクレームを見られず、
 * 同じ集約の先頭と後続を別々のインスタンスがクレームして配信の順序が逆転しうる。
 * すべての DB アクセスは `database.transaction`(reuse-or-create)で実行するため、
 * イベントの保存と同じトランザクションで Outbox に書き込める。
 */
export function createPostgresOutboxStore(database: PostgresDatabase): OutboxStore {
  const insert = (tx: Transaction, entry: OutboxEntry) =>
    tx.query(
      `INSERT INTO outbox (id, aggregate_id, aggregate_type, event_type, payload, metadata, topic,
                           partition_key, status, retry_count, created_at, processed_at, error_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        entry.id,
        entry.aggregateId,
        entry.aggregateType,
        entry.eventType,
        entry.payload,
        entry.metadata,
        entry.topic,
        entry.partitionKey,
        entry.status,
        entry.retryCount,
        timestampParameter(entry.createdAt),
        entry.processedAt === undefined ? null : timestampParameter(entry.processedAt),
        entry.errorMessage ?? null,
      ],
    );

  const findByStatus = async (status: OutboxStatus, limit = 100) => {
    const rows = await database.transaction((tx) =>
      tx.query<OutboxRow>(`SELECT ${COLUMNS} FROM outbox WHERE status = $1 ORDER BY seq LIMIT $2`, [
        status,
        limit,
      ]),
    );
    return rows.map(toOutboxEntry);
  };

  return {
    save: async (entry) => {
      await database.transaction((tx) => insert(tx, entry));
    },

    saveAll: async (entries) => {
      await database.transaction(async (tx) => {
        // 挿入順に seq を採番させるため、1件ずつ順に挿入する
        for (const entry of entries) await insert(tx, entry);
      });
    },

    findPending: (limit = 100) => findByStatus('PENDING', limit),

    claimPending: (instanceId, limit, leaseUntil, now) =>
      database.transaction(async (tx) => {
        // 先に始まったクレームのコミットを待ち、そのクレームが見えるスナップショットで候補を選ぶ
        await tx.query('SELECT pg_advisory_xact_lock($1)', [CLAIM_LOCK_KEY]);
        // クレームできる = 未クレーム / lease 失効 / 自インスタンスの既存クレーム(lease 延長)。
        // 同一集約に他インスタンスの有効なクレームがあれば、その集約は丸ごと除外する
        // (集約単位の分担を保証し、順序が複数インスタンスに分かれるのを防ぐ)
        const candidates = await tx.query<{ readonly seq: string }>(
          `SELECT o.seq FROM outbox o
           WHERE o.status = 'PENDING'
             AND (o.claimed_until IS NULL OR o.claimed_until <= $2 OR o.claimed_by = $1)
             AND NOT EXISTS (
               SELECT 1 FROM outbox o2
               WHERE o2.aggregate_id = o.aggregate_id
                 AND o2.status = 'PENDING'
                 AND o2.claimed_until > $2
                 AND o2.claimed_by <> $1
             )
           ORDER BY o.seq
           LIMIT $3
           FOR UPDATE SKIP LOCKED`,
          [instanceId, timestampParameter(now), limit],
        );
        if (candidates.length === 0) return [];
        const seqs = candidates.map((row) => row.seq);
        const rows = await tx.query<OutboxRow>(
          `UPDATE outbox SET claimed_by = $1, claimed_until = $2
           WHERE seq = ANY($3::bigint[])
           RETURNING ${COLUMNS}`,
          [instanceId, timestampParameter(leaseUntil), seqs],
        );
        return rows.map(toOutboxEntry).sort((a, b) => a.seq - b.seq);
      }),

    findByStatus,

    markAsProcessed: async (id) => {
      await database.transaction((tx) =>
        tx.query(`UPDATE outbox SET status = 'PROCESSED', processed_at = $2 WHERE id = $1`, [
          id,
          timestampParameter(new Date()),
        ]),
      );
    },

    markAsFailed: (id, errorMessage, nextRetryAt, maxRetryCount) =>
      database.transaction(async (tx) => {
        // retry_count は単一の UPDATE の式で増やす(読んでから更新するレースを防ぐ)。
        // クレームも解放し、バックオフ後はどのインスタンスでもリトライできるようにする。
        // 増やした後の retry_count が上限を超えたら DEAD(恒久失敗)にする
        const updated = await tx.query<{ readonly status: string }>(
          `UPDATE outbox SET
             retry_count = retry_count + 1,
             error_message = $2,
             status = CASE WHEN retry_count + 1 > $4 THEN 'DEAD' ELSE 'PENDING' END,
             next_retry_at = CASE WHEN retry_count + 1 > $4 THEN NULL ELSE $3::timestamp END,
             claimed_by = NULL,
             claimed_until = NULL
           WHERE id = $1 AND status = 'PENDING'
           RETURNING status`,
          [id, errorMessage, timestampParameter(nextRetryAt), maxRetryCount],
        );
        const current =
          updated[0] ??
          (
            await tx.query<{ readonly status: string }>(`SELECT status FROM outbox WHERE id = $1`, [
              id,
            ])
          )[0];
        if (current === undefined) throw new Error(`Outbox entry not found: ${id}`);
        return toStatus(current.status);
      }),

    deleteProcessed: async (olderThan) => {
      await database.transaction((tx) =>
        tx.query(`DELETE FROM outbox WHERE status = 'PROCESSED' AND processed_at < $1`, [
          timestampParameter(olderThan),
        ]),
      );
    },

    findById: async (id) => {
      const rows = await database.transaction((tx) =>
        tx.query<OutboxRow>(`SELECT ${COLUMNS} FROM outbox WHERE id = $1`, [id]),
      );
      const row = rows[0];
      return row === undefined ? undefined : toOutboxEntry(row);
    },
  };
}

type OutboxRow = {
  readonly seq: string;
  readonly id: string;
  readonly aggregate_id: string;
  readonly aggregate_type: string;
  readonly event_type: string;
  readonly payload: Uint8Array;
  readonly metadata: Uint8Array;
  readonly topic: string;
  readonly partition_key: string;
  readonly status: string;
  readonly retry_count: number;
  readonly created_at: Date;
  readonly processed_at: Date | null;
  readonly error_message: string | null;
  readonly next_retry_at: Date | null;
  readonly claimed_by: string | null;
  readonly claimed_until: Date | null;
};

const STATUSES: readonly string[] = [
  'PENDING',
  'PROCESSED',
  'DEAD',
] satisfies readonly OutboxStatus[];

function toStatus(status: string): OutboxStatus {
  if (!isOutboxStatus(status)) throw new Error(`outbox.status の値が不正です: ${status}`);
  return status;
}

function isOutboxStatus(status: string): status is OutboxStatus {
  return STATUSES.includes(status);
}

function toOutboxEntry(row: OutboxRow): OutboxEntry {
  return {
    id: row.id,
    aggregateId: row.aggregate_id,
    aggregateType: row.aggregate_type,
    eventType: row.event_type,
    payload: byteaColumn(row.payload),
    metadata: byteaColumn(row.metadata),
    topic: row.topic,
    partitionKey: row.partition_key,
    status: toStatus(row.status),
    retryCount: row.retry_count,
    createdAt: row.created_at,
    ...(row.processed_at !== null && { processedAt: row.processed_at }),
    ...(row.error_message !== null && { errorMessage: row.error_message }),
    seq: bigintColumn(row.seq, 'outbox.seq'),
    ...(row.next_retry_at !== null && { nextRetryAt: row.next_retry_at }),
    ...(row.claimed_by !== null && { claimedBy: row.claimed_by }),
    ...(row.claimed_until !== null && { claimedUntil: row.claimed_until }),
  };
}
