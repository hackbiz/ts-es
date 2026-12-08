// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/core/event/EventEnvelope.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/core/event/DomainEvent.kt(EventMetadata)
import { generateUuidV7 } from '../aggregate/aggregate-id.ts';
import type { DomainEvent } from './event.ts';

/** イベントのメタデータ */
export type EventMetadata = {
  /** 相関ID(一連の操作を追跡) */
  readonly correlationId?: string;
  /** 因果ID(このイベントの原因となったイベント/コマンドのID) */
  readonly causationId?: string;
  /** 操作を行ったユーザーのID */
  readonly userId?: string;
  /** メタデータのタイムスタンプ(通常は occurredAt と同じ) */
  readonly timestamp: Date;
  /** 追加のメタデータ */
  readonly additionalData: Readonly<Record<string, string>>;
};

/** メタデータを作る。timestamp を省略すると現在時刻、additionalData を省略すると空になる */
export function eventMetadata(init: Partial<EventMetadata> = {}): EventMetadata {
  return {
    ...init,
    timestamp: init.timestamp ?? new Date(),
    additionalData: init.additionalData ?? {},
  };
}

/**
 * イベントエンベロープ
 *
 * インフラ的関心事(eventId, occurredAt, metadata)をドメインイベントから分離し、
 * ドメインイベントを純粋なドメインデータとして保つ。
 */
export type EventEnvelope<E extends DomainEvent = DomainEvent> = {
  /** イベントの一意識別子(UUIDv7) */
  readonly eventId: string;
  /** イベント発生時刻 */
  readonly occurredAt: Date;
  readonly metadata: EventMetadata;
  /** ドメインイベント本体 */
  readonly payload: E;
  readonly aggregateId: string;
  readonly aggregateType: string;
};

/** エンベロープを作る。eventId は UUIDv7、occurredAt は現在時刻、metadata は {@link eventMetadata} を既定値とする */
export function eventEnvelope<E extends DomainEvent>(init: {
  readonly payload: E;
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly eventId?: string;
  readonly occurredAt?: Date;
  readonly metadata?: EventMetadata;
}): EventEnvelope<E> {
  return {
    eventId: init.eventId ?? generateUuidV7(),
    occurredAt: init.occurredAt ?? new Date(),
    metadata: init.metadata ?? eventMetadata(),
    payload: init.payload,
    aggregateId: init.aggregateId,
    aggregateType: init.aggregateType,
  };
}

/**
 * このイベントを原因として発行する後続イベント用のメタデータを作る
 *
 * プロセスマネージャー等がイベント連鎖の中で dispatch する際に使うことで、
 * correlation / causation の追跡が途切れない:
 * - correlationId: 受信イベントから継承(未設定なら本イベントの eventId で新規開始)
 * - causationId: 本イベントの eventId
 * - userId / additionalData: 受信イベントから継承
 */
export function asCausationMetadata(envelope: EventEnvelope): EventMetadata {
  const { eventId, metadata } = envelope;
  return eventMetadata({
    correlationId: metadata.correlationId ?? eventId,
    causationId: eventId,
    ...(metadata.userId !== undefined && { userId: metadata.userId }),
    additionalData: metadata.additionalData,
  });
}
