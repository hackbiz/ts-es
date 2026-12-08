// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/store/versioning/EventUpcaster.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/store/versioning/JsonObjectUpcaster.kt
import { isRecord } from '../event-metadata-codec.ts';

/**
 * イベントアップキャスター
 *
 * 古いバージョンのイベントペイロード(JSON)を新しいバージョンに変換する。
 * JSON → JSON の変換なので連鎖できる(v1 → v2 → v3)。
 */
export type EventUpcaster = {
  /** 対象のイベントタイプ(現在の正規識別子) */
  readonly eventType: string;
  /** 変換元のバージョン */
  readonly fromVersion: number;
  /** 変換先のバージョン */
  readonly toVersion: number;
  /** 古いバージョンのペイロード(JSON 文字列)を新しいバージョンに変換する */
  upcast(oldPayload: string): string;
};

/** JSON の値 */
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;

/** JSON のオブジェクト */
export type JsonObject = { readonly [key: string]: JsonValue };

/**
 * JSON 木表現({@link JsonObject})で変換を書くアップキャスターを作る
 *
 * 文字列置換による壊れやすい変換を避けられる:
 *
 * ```ts
 * const userRegisteredV1ToV2 = jsonObjectUpcaster({
 *   eventType: 'UserRegistered',
 *   fromVersion: 1,
 *   toVersion: 2,
 *   upcast: (tree) => ({ ...tree, plan: 'FREE' }),
 * });
 * ```
 */
export function jsonObjectUpcaster(definition: {
  readonly eventType: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly upcast: (tree: JsonObject) => JsonObject;
}): EventUpcaster {
  const { eventType, fromVersion, toVersion, upcast } = definition;
  return {
    eventType,
    fromVersion,
    toVersion,
    upcast: (oldPayload) => JSON.stringify(upcast(parseJsonObject(oldPayload, eventType))),
  };
}

function parseJsonObject(json: string, eventType: string): JsonObject {
  const value: unknown = JSON.parse(json);
  if (!isRecord(value)) {
    throw new Error(`イベント ${eventType} のペイロードが JSON オブジェクトではありません`);
  }
  // JSON.parse の結果なので、値はすべて JSON の値
  return value as JsonObject;
}
