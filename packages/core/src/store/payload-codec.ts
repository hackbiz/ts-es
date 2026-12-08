// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/store/PayloadCodec.kt

/**
 * シリアライズ済みペイロードのエンコード/デコード戦略
 *
 * イベントシリアライザはペイロードのバイト列表現をこのコーデックに委譲する。
 */
export interface PayloadCodec {
  /** 値をバイト列にエンコードする */
  encode(value: unknown): Uint8Array;
  /** バイト列から値をデコードする */
  decode(bytes: Uint8Array): unknown;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * JSON ペイロードコーデック(既定)
 *
 * UTF-8 の JSON バイト列と相互変換する。Date は ISO-8601 文字列、Set は配列として書き込む。
 */
export const jsonPayloadCodec: PayloadCodec = {
  encode: (value) =>
    encoder.encode(
      JSON.stringify(value, (_key, field: unknown) => (field instanceof Set ? [...field] : field)),
    ),
  decode: (bytes) => JSON.parse(decoder.decode(bytes)),
};
