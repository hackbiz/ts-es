// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/core/aggregate/AggregateId.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/core/aggregate/AggregateIdCompanion.kt
import type { ValidationError } from '../error/domain-error.ts';
import { ensure, type Raise } from '../error/raise.ts';

declare const aggregateIdBrand: unique symbol;

/**
 * 集約ID。小文字の UUID 文字列に、集約ごとの名前 `N` のブランドを付けたもの
 *
 * 名前が異なる集約IDどうし(`AggregateId<'UserId'>` と `AggregateId<'DiaryId'>`)は互いに代入できない。
 */
export type AggregateId<N extends string = string> = string & {
  readonly [aggregateIdBrand]: N;
};

/** 集約IDの UUID フォーマットが不正な場合のバリデーションエラー */
export type InvalidAggregateIdFormat = ValidationError & {
  readonly type: 'InvalidAggregateIdFormat';
  readonly invalidValue: string;
};

/** 集約IDのファクトリ */
export type AggregateIdFactory<N extends string> = {
  /** UUIDv7 で新しいIDを生成する */
  generate(): AggregateId<N>;
  /** UUID 文字列を検証してIDを作る。大文字は小文字に正規化する */
  create(raise: Raise<InvalidAggregateIdFormat>, value: string): AggregateId<N>;
  /**
   * 検証済みの値(保存済みデータの復元やテスト)からIDを作る
   *
   * UUID として解釈できない値は例外を投げる(移植元の `Uuid.parse` と同じ)。
   */
  unsafeFrom(value: string): AggregateId<N>;
};

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** UUID の文字列表現(大文字・小文字を問わない)かどうか */
export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * 集約IDを定義する
 *
 * ```ts
 * export const CounterId = defineAggregateId('CounterId');
 * export type CounterId = AggregateId<'CounterId'>;
 * ```
 */
export function defineAggregateId<const N extends string>(name: N): AggregateIdFactory<N> {
  // ブランドは型上のものなので、実体は正規化した UUID 文字列そのもの
  const brand = (value: string) => value.toLowerCase() as AggregateId<N>;

  return {
    generate: () => brand(generateUuidV7()),
    create: (raise, value) => {
      ensure(raise, isUuid(value), () => ({
        type: 'InvalidAggregateIdFormat',
        invalidValue: value,
        reason: `Invalid UUID format: ${value}`,
      }));
      return brand(value);
    },
    unsafeFrom: (value) => {
      if (!isUuid(value)) {
        throw new Error(`${name} の値が UUID の形式ではありません: ${value}`);
      }
      return brand(value);
    },
  };
}

/**
 * UUIDv7(RFC 9562)を生成する
 *
 * 先頭 48 ビットが epoch ミリ秒のため、生成順にほぼ整列する。
 */
export function generateUuidV7(): string {
  const timestamp = Date.now().toString(16).padStart(12, '0');
  const random = Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  // バリアント(上位 2 ビットが 10)
  const variant = ((Number.parseInt(random.charAt(3), 16) & 0x3) | 0x8).toString(16);
  return [
    timestamp.slice(0, 8),
    timestamp.slice(8),
    `7${random.slice(0, 3)}`,
    `${variant}${random.slice(4, 7)}`,
    random.slice(7, 19),
  ].join('-');
}
