// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/messaging/outbox/OutboxEntry.kt
import { generateUuidV7 } from '../../aggregate/aggregate-id.ts';

/**
 * Outbox エントリのステータス
 *
 * 遷移: PENDING → PROCESSED(配信成功)/ PENDING → DEAD(リトライ上限超過)。
 * 一時的な配信失敗では PENDING のまま retryCount / nextRetryAt が更新され、バックオフ後に再試行される。
 * DEAD は自動では再試行されない(運用での調査・手動再投入の対象)。
 */
export type OutboxStatus = 'PENDING' | 'PROCESSED' | 'DEAD';

/** Outbox テーブルのエントリ */
export type OutboxEntry = {
  readonly id: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  /** 永続化識別子(イベントの `type`) */
  readonly eventType: string;
  readonly payload: Uint8Array;
  readonly metadata: Uint8Array;
  readonly topic: string;
  readonly partitionKey: string;
  readonly status: OutboxStatus;
  readonly retryCount: number;
  readonly createdAt: Date;
  readonly processedAt?: Date;
  readonly errorMessage?: string;
  /**
   * ストアが採番する単調増加のシーケンス(挿入順)。保存前は 0
   *
   * 同一集約内では楽観ロックが append を直列化するため、seq 順 = イベント順になる。
   */
  readonly seq: number;
  /** 次にリトライできる時刻(バックオフ)。無ければ即時に処理できる */
  readonly nextRetryAt?: Date;
  /** このエントリをクレーム中の Relay インスタンスID(lease 方式) */
  readonly claimedBy?: string;
  /** クレームの有効期限。期限切れのクレームは他のインスタンスが回収できる */
  readonly claimedUntil?: Date;
};

/**
 * Outbox エントリを作る
 *
 * 省略した項目の既定値: id は UUIDv7、status は PENDING、retryCount は 0、createdAt は現在時刻、seq は 0。
 */
export function outboxEntry(
  init: Pick<
    OutboxEntry,
    | 'aggregateId'
    | 'aggregateType'
    | 'eventType'
    | 'payload'
    | 'metadata'
    | 'topic'
    | 'partitionKey'
  > &
    Partial<OutboxEntry>,
): OutboxEntry {
  return {
    ...init,
    id: init.id ?? generateUuidV7(),
    status: init.status ?? 'PENDING',
    retryCount: init.retryCount ?? 0,
    createdAt: init.createdAt ?? new Date(),
    seq: init.seq ?? 0,
  };
}
