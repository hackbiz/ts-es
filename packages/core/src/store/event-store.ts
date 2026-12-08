// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/store/EventStore.kt
import type { OptimisticLockError } from '../error/domain-error.ts';
import type { Raise } from '../error/raise.ts';
import type { EventEnvelope } from '../event/envelope.ts';

/** イベントストア */
export interface EventStore {
  /**
   * イベントを保存する(楽観的排他制御あり)
   *
   * 集約の現在のバージョンが `expectedVersion` と異なる場合は {@link OptimisticLockError} を raise し、
   * 何も保存しない。
   *
   * @param expectedVersion 期待するバージョン(イベント適用前の集約バージョン)
   */
  append(
    raise: Raise<OptimisticLockError>,
    aggregateId: string,
    aggregateType: string,
    envelopes: readonly EventEnvelope[],
    expectedVersion: number,
  ): Promise<AppendResult>;

  /** 集約の現在のバージョン(イベントがなければ 0) */
  getAggregateVersion(aggregateId: string): Promise<number>;

  /**
   * 集約のイベントをバージョン順に取得する
   *
   * @param fromVersion このバージョンより後のイベントのみを取得する(既定は 0 = 全て)
   */
  findByAggregateId(aggregateId: string, fromVersion?: number): Promise<readonly StoredEvent[]>;

  /**
   * 全イベントをグローバル順に取得する
   *
   * @param fromPosition このポジションより後のイベントのみを取得する(既定は 0)
   * @param limit 取得するイベント数の上限(既定は 1000)
   */
  findAll(fromPosition?: number, limit?: number): Promise<readonly StoredEvent[]>;

  /** 指定した集約タイプのイベントをグローバル順に取得する */
  findByAggregateType(
    aggregateType: string,
    fromPosition?: number,
    limit?: number,
  ): Promise<readonly StoredEvent[]>;

  /** 最新のグローバルポジション(イベントがなければ 0) */
  getLatestGlobalPosition(): Promise<number>;

  /** 指定時刻以前に発生した集約のイベントを取得する(タイムトラベル用) */
  findByAggregateIdUntil(aggregateId: string, until: Date): Promise<readonly StoredEvent[]>;

  /** 指定バージョンまでの集約のイベントを取得する */
  findByAggregateIdUntilVersion(
    aggregateId: string,
    untilVersion: number,
  ): Promise<readonly StoredEvent[]>;
}

/** イベントの保存結果 */
export type AppendResult = {
  readonly newVersion: number;
  readonly globalPosition: number;
  readonly storedEvents: readonly StoredEvent[];
};

/** 保存されたイベント */
export type StoredEvent = {
  readonly eventId: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  /** 永続化識別子(イベントの `type`) */
  readonly eventType: string;
  readonly payload: Uint8Array;
  readonly metadata: Uint8Array;
  readonly occurredAt: Date;
  readonly globalPosition: number;
  readonly aggregateVersion: number;
  /** 保存時点のペイロードのスキーマバージョン */
  readonly schemaVersion: number;
};
