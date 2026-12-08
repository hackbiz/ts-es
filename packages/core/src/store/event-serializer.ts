// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/store/EventStore.kt(EventSerializer)
// - framework-ksp/src/main/kotlin/com/oghrk/es/ksp/EventSerializerProcessor.kt(生成物の挙動)
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { EventMetadata } from '../event/envelope.ts';
import type { DomainEvent, EventDefinition, EventOf } from '../event/event.ts';
import { decodeEventMetadata, encodeEventMetadata, isRecord } from './event-metadata-codec.ts';
import { jsonPayloadCodec, type PayloadCodec } from './payload-codec.ts';

/**
 * イベントシリアライザ
 *
 * 失敗はすべて例外で通知する。保存済みイベントの読み出しでは、リポジトリが例外を
 * `DeserializationError` に変換する。
 */
export interface EventSerializer<E extends DomainEvent = DomainEvent> {
  /** イベントの `type` を除くフィールドをバイト列にする */
  serialize(event: E): Uint8Array;
  serializeMetadata(metadata: EventMetadata): Uint8Array;
  /**
   * バイト列からイベントを復元する
   *
   * @param eventType 保存済みの eventType(現在の `type` または alias)
   * @param schemaVersion ペイロードが保存された時点のスキーマバージョン
   */
  deserialize(payload: Uint8Array, eventType: string, schemaVersion: number): E;
  deserializeMetadata(payload: Uint8Array): EventMetadata;
  /** 指定イベントタイプの現在のスキーマバージョン。保存時の schemaVersion に使う */
  currentSchemaVersion(eventType: string): number;
  /** 保存済み eventType を現在の `type` に解決する。alias でなければそのまま返す */
  canonicalEventType(storedEventType: string): string;
}

/**
 * イベント定義からシリアライザを作る
 *
 * ```ts
 * const serializer = createEventSerializer([UserRegistered, UserWithdrawn]);
 * ```
 *
 * - ペイロードはイベントから `type` を除いたフィールド。既定は JSON({@link jsonPayloadCodec})
 * - デシリアライズでは、保存済みペイロードに `defaults` を補ってからスキーマで検証・変換する
 * - 識別子(`type` と `aliases`)はシリアライザ全体で一意でなければならず、重複すると例外を投げる
 * - スキーマの検証は同期でなければならない(非同期の検証は例外を投げる)
 */
export function createEventSerializer<const D extends readonly EventDefinition[]>(
  events: D,
  options: { readonly codec?: PayloadCodec } = {},
): EventSerializer<EventOf<D[number]>> {
  const codec = options.codec ?? jsonPayloadCodec;
  const definitions = new Map<string, EventDefinition>();
  for (const definition of events) {
    for (const identifier of [definition.type, ...definition.aliases]) {
      if (definitions.has(identifier)) {
        throw new Error(`イベントの識別子 "${identifier}" が重複しています`);
      }
      definitions.set(identifier, definition);
    }
  }

  const definitionOf = (eventType: string): EventDefinition => {
    const definition = definitions.get(eventType);
    if (definition === undefined) throw new Error(`未知のイベント型です: ${eventType}`);
    return definition;
  };

  return {
    serialize: (event) => {
      const { type, ...payload }: DomainEvent = event;
      definitionOf(type);
      return codec.encode(payload);
    },
    serializeMetadata: (metadata) => encodeEventMetadata(codec, metadata),
    deserialize: (payload, eventType) => {
      const definition = definitionOf(eventType);
      const raw = codec.decode(payload);
      if (!isRecord(raw)) {
        throw new Error(`イベント ${eventType} のペイロードが JSON オブジェクトではありません`);
      }
      const result = definition.schema['~standard'].validate({ ...definition.defaults, ...raw });
      if (result instanceof Promise) {
        throw new Error(`イベント ${eventType} のスキーマは非同期の検証には対応していません`);
      }
      if (result.issues !== undefined) {
        throw new Error(
          `イベント ${eventType} のペイロードがスキーマに適合しません: ${formatIssues(result.issues)}`,
        );
      }
      // スキーマの出力に type を加えたものが EventOf<D[number]> の定義そのもの
      return { type: definition.type, ...result.value } as EventOf<D[number]>;
    },
    deserializeMetadata: (payload) => decodeEventMetadata(codec, payload),
    currentSchemaVersion: () => 1,
    canonicalEventType: (storedEventType) =>
      definitions.get(storedEventType)?.type ?? storedEventType,
  };
}

function formatIssues(issues: readonly StandardSchemaV1.Issue[]): string {
  return issues
    .map(({ message, path }) => {
      const keys = (path ?? []).map((segment) =>
        String(typeof segment === 'object' ? segment.key : segment),
      );
      return keys.length > 0 ? `${keys.join('.')}: ${message}` : message;
    })
    .join('; ');
}
