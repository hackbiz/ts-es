// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/store/versioning/VersionedEventSerializer.kt
import type { DomainEvent } from '../../event/event.ts';
import { isRecord } from '../event-metadata-codec.ts';
import type { EventSerializer } from '../event-serializer.ts';
import type { StoredEvent } from '../event-store.ts';
import { jsonPayloadCodec, type PayloadCodec } from '../payload-codec.ts';
import type { EventUpcasterChain } from './event-upcaster-chain.ts';

/** アップキャストに対応したイベントシリアライザ */
export type VersionedEventSerializer<E extends DomainEvent = DomainEvent> = EventSerializer<E> & {
  /** 保存済みイベントを、保存時の schemaVersion から最新バージョンへアップキャストして復元する */
  deserializeStoredEvent(storedEvent: StoredEvent): E;
};

/**
 * シリアライザをアップキャスト対応にする
 *
 * ```ts
 * const serializer = createVersionedEventSerializer(
 *   createEventSerializer([UserRegistered]),
 *   createEventUpcasterChain([userRegisteredV1ToV2]),
 * );
 * ```
 *
 * - シリアライズは `delegate` に委譲する(新しいイベントは常に最新バージョンで保存される)
 * - デシリアライズでは、保存済み eventType を `canonicalEventType` で現在の正規識別子に解決して
 *   からチェインを照会する。リネーム後(`aliases`)も、新名で登録したアップキャスターが旧識別子で
 *   保存されたイベントに適用される
 * - `schemaVersion` が最新でない場合だけアップキャストするため、最新バージョンで保存された
 *   イベントが再アップキャストされることはない
 * - `currentSchemaVersion` はチェインから導出する
 *
 * @param options.codec ペイロードのコーデック(`delegate` と同じもの)。デコード結果は JSON の
 *   オブジェクトでなければならない(既定は {@link jsonPayloadCodec})
 */
export function createVersionedEventSerializer<E extends DomainEvent>(
  delegate: EventSerializer<E>,
  upcasterChain: EventUpcasterChain,
  options: { readonly codec?: PayloadCodec } = {},
): VersionedEventSerializer<E> {
  const codec = options.codec ?? jsonPayloadCodec;

  const deserialize = (payload: Uint8Array, eventType: string, schemaVersion: number): E => {
    const canonical = delegate.canonicalEventType(eventType);
    const currentVersion = upcasterChain.getCurrentVersion(canonical);
    if (!upcasterChain.needsUpcast(canonical, schemaVersion)) {
      return delegate.deserialize(payload, canonical, currentVersion);
    }
    const tree = codec.decode(payload);
    if (!isRecord(tree)) {
      throw new Error(`イベント ${eventType} のペイロードが JSON オブジェクトではありません`);
    }
    const upcasted: unknown = JSON.parse(
      upcasterChain.upcast(JSON.stringify(tree), canonical, schemaVersion),
    );
    return delegate.deserialize(codec.encode(upcasted), canonical, currentVersion);
  };

  return {
    serialize: (event) => delegate.serialize(event),
    serializeMetadata: (metadata) => delegate.serializeMetadata(metadata),
    deserialize,
    deserializeStoredEvent: (stored) =>
      deserialize(stored.payload, stored.eventType, stored.schemaVersion),
    deserializeMetadata: (payload) => delegate.deserializeMetadata(payload),
    currentSchemaVersion: (eventType) => upcasterChain.getCurrentVersion(eventType),
    canonicalEventType: (storedEventType) => delegate.canonicalEventType(storedEventType),
  };
}
