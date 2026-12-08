// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/core/error/DomainError.kt

/** ドメインエラーの基底。`type` タグで判別する */
export type DomainError = { readonly type: string };

/** バリデーションエラー */
export type ValidationError = DomainError & { readonly reason: string };

/** 楽観的排他制御の競合エラー */
export type OptimisticLockError = {
  readonly type: 'OptimisticLockError';
  readonly aggregateId: string;
  readonly expectedVersion: number;
  readonly actualVersion: number;
};

/** 集約が見つからない場合のエラー */
export type AggregateNotFound = {
  readonly type: 'AggregateNotFound';
  readonly aggregateId: string;
  readonly aggregateType: string;
};

/** イベントのシリアライズ失敗 */
export type SerializationError = {
  readonly type: 'SerializationError';
  readonly message: string;
  readonly cause?: unknown;
};

/**
 * 保存済みイベントのデシリアライズ失敗
 *
 * リプレイ中の1件でも失敗した場合、不完全な履歴から「正しそうに見える誤った集約」を
 * 復元するのではなく、このエラーで fail-fast する。
 */
export type DeserializationError = {
  readonly type: 'DeserializationError';
  readonly message: string;
  readonly eventType: string;
  readonly eventId?: string;
  readonly schemaVersion?: number;
  readonly cause?: unknown;
};

/** 永続化の失敗 */
export type PersistenceError = {
  readonly type: 'PersistenceError';
  readonly message: string;
  readonly cause?: unknown;
};

/** イベントストア関連のエラー */
export type EventStoreError = SerializationError | DeserializationError | PersistenceError;
