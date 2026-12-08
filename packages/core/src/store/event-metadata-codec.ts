// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/store/EventMetadataJsonSerializer.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/store/EsInstantSerializer.kt
import type { EventMetadata } from '../event/envelope.ts';
import type { PayloadCodec } from './payload-codec.ts';

/**
 * メタデータをエンコードする
 *
 * Kotlin 版と同じ形式: 値のないフィールドと空の additionalData は省略し、timestamp は ISO-8601 文字列
 */
export function encodeEventMetadata(codec: PayloadCodec, metadata: EventMetadata): Uint8Array {
  const { correlationId, causationId, userId, timestamp, additionalData } = metadata;
  return codec.encode({
    ...(correlationId !== undefined && { correlationId }),
    ...(causationId !== undefined && { causationId }),
    ...(userId !== undefined && { userId }),
    timestamp: timestamp.toISOString(),
    ...(Object.keys(additionalData).length > 0 && { additionalData }),
  });
}

/**
 * メタデータをデコードする
 *
 * 欠けたフィールドと null は既定値(timestamp は epoch 0、additionalData は空)で読む。
 * timestamp は ISO-8601 文字列に加え、旧フォーマット(epoch ミリ秒の数値)も読める。
 * 形式が不正な場合は例外を投げる。
 */
export function decodeEventMetadata(codec: PayloadCodec, bytes: Uint8Array): EventMetadata {
  const raw = codec.decode(bytes);
  if (!isRecord(raw)) throw new Error('メタデータが JSON オブジェクトではありません');

  const correlationId = optionalString(raw, 'correlationId');
  const causationId = optionalString(raw, 'causationId');
  const userId = optionalString(raw, 'userId');
  return {
    ...(correlationId !== undefined && { correlationId }),
    ...(causationId !== undefined && { causationId }),
    ...(userId !== undefined && { userId }),
    timestamp: decodeInstant(raw.timestamp),
    additionalData: decodeAdditionalData(raw.additionalData),
  };
}

function decodeInstant(value: unknown): Date {
  if (value === undefined || value === null) return new Date(0);
  const date = typeof value === 'string' || typeof value === 'number' ? new Date(value) : undefined;
  if (date === undefined || Number.isNaN(date.getTime())) {
    throw new Error(`メタデータの timestamp を解釈できません: ${JSON.stringify(value)}`);
  }
  return date;
}

function decodeAdditionalData(value: unknown): Readonly<Record<string, string>> {
  if (value === undefined || value === null) return {};
  if (isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string')) {
    // 直前の検証で値はすべて文字列
    return { ...(value as Record<string, string>) };
  }
  throw new Error('メタデータの additionalData が文字列の連想配列ではありません');
}

function optionalString(raw: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error(`メタデータの ${key} が文字列ではありません`);
  return value;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
