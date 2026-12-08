// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/core/valueobject/StringValue.kt / Value.kt
// - framework-ksp/src/main/kotlin/com/oghrk/es/ksp/StringValueProcessor.kt / ValueProcessor.kt(生成物の挙動)
import { ensure, type Raise } from '../error/raise.ts';

declare const valueBrand: unique symbol;

/** 値オブジェクト。裏付け型 `T` に名前 `N` のブランドを付けたもの */
export type Value<N extends string, T> = T & { readonly [valueBrand]: N };

/** 値オブジェクトのバリデーションエラー(`Invalid<名前>`) */
export type InvalidValue<N extends string> = {
  readonly type: `Invalid${N}`;
  readonly reason: string;
};

/** {@link stringValue} の検証条件 */
export type StringValueOptions = {
  /** 最小文字数 */
  readonly minLength?: number;
  /** 最大文字数 */
  readonly maxLength?: number;
  /** 空白文字のみの値を拒否する */
  readonly notBlank?: true;
  /** 値全体が一致しなければならない正規表現 */
  readonly pattern?: string;
  /** create で値を trim してから検証・生成する */
  readonly trim?: true;
  /** 空文字の値を返す empty() を提供する */
  readonly empty?: true;
};

type Validates<O extends StringValueOptions> = O extends
  | { readonly minLength: number }
  | { readonly maxLength: number }
  | { readonly notBlank: true }
  | { readonly pattern: string }
  ? true
  : false;

/** {@link stringValue} が返すファクトリ */
export type StringValueFactory<N extends string, O extends StringValueOptions> = {
  /** 検証条件があれば検証して生成する。検証条件がなければ raise を取らない */
  readonly create: Validates<O> extends true
    ? (raise: Raise<InvalidValue<N>>, value: string) => Value<N, string>
    : (value: string) => Value<N, string>;
  /** 検証済みの値(保存済みデータの復元やテスト)から、検証も trim もせずに生成する */
  readonly unsafeFrom: (value: string) => Value<N, string>;
} & (O extends { readonly empty: true } ? { readonly empty: () => Value<N, string> } : unknown);

/**
 * 文字列の値オブジェクトを定義する
 *
 * ```ts
 * export const DiaryTitle = stringValue('DiaryTitle', { minLength: 1, maxLength: 100, trim: true });
 * export type DiaryTitle = Value<'DiaryTitle', string>;
 *
 * DiaryTitle.create(raise, input); // Raise<InvalidValue<'DiaryTitle'>>
 * ```
 *
 * 検証は trim → notBlank → 文字数 → pattern の順に行い、最初に満たさない条件で
 * `{ type: 'Invalid<名前>', reason }` を raise する。検証条件(minLength / maxLength / notBlank /
 * pattern)がひとつもなければ、create は raise を取らない。options はリテラルで渡すこと。
 */
export function stringValue<const N extends string, const O extends StringValueOptions>(
  name: N,
  options: O,
): StringValueFactory<N, O> {
  const { minLength, maxLength, notBlank, pattern, trim, empty } = options;
  const regex = pattern === undefined ? undefined : new RegExp(`^(?:${pattern})$`);
  // ブランドは型上のものなので、実体は文字列そのもの
  const brand = (value: string) => value as Value<N, string>;

  const validate = (raise: Raise<InvalidValue<N>>, value: string): Value<N, string> => {
    const v = trim ? value.trim() : value;
    const invalid = (reason: string) => () => ({ type: `Invalid${name}` as const, reason });
    if (notBlank) ensure(raise, v.trim() !== '', invalid(`${name} cannot be blank`));
    if (minLength !== undefined && maxLength !== undefined) {
      ensure(
        raise,
        v.length >= minLength && v.length <= maxLength,
        invalid(`${name} must be between ${minLength} and ${maxLength} characters`),
      );
    } else if (maxLength !== undefined) {
      ensure(
        raise,
        v.length <= maxLength,
        invalid(`${name} must be at most ${maxLength} characters`),
      );
    } else if (minLength !== undefined) {
      ensure(
        raise,
        v.length >= minLength,
        invalid(`${name} must be at least ${minLength} characters`),
      );
    }
    if (regex !== undefined)
      ensure(raise, regex.test(v), invalid(`${name} has invalid format: ${v}`));
    return brand(v);
  };

  const validates =
    minLength !== undefined || maxLength !== undefined || notBlank === true || regex !== undefined;
  const factory = {
    create: validates ? validate : (value: string) => brand(trim ? value.trim() : value),
    unsafeFrom: brand,
    ...(empty && { empty: () => brand('') }),
  };
  // create の引数は検証条件の有無で決まり、型(Validates<O>)と実体は同じ条件で分岐している
  return factory as StringValueFactory<N, O>;
}

/** 検証関数を持つ {@link value} のファクトリ */
export type ValidatedValueFactory<N extends string, T> = {
  readonly create: (raise: Raise<InvalidValue<N>>, value: T) => Value<N, T>;
  /** 検証済みの値(保存済みデータの復元やテスト)から、検証せずに生成する */
  readonly unsafeFrom: (value: T) => Value<N, T>;
};

/** 検証関数を持たない {@link value} のファクトリ */
export type PlainValueFactory<N extends string, T> = {
  readonly create: (value: T) => Value<N, T>;
  readonly unsafeFrom: (value: T) => Value<N, T>;
};

/**
 * 任意の型を裏付けとする値オブジェクトを定義する
 *
 * `validate` は不正な値に対して理由を返し、正しい値には undefined を返す。理由を返した値は
 * create で `{ type: 'Invalid<名前>', reason }` を raise する。
 *
 * ```ts
 * export const Money = value('Money', {
 *   validate: (amount: number) => (amount < 0 ? `金額は負の値にできません: ${amount}` : undefined),
 * });
 * export type Money = Value<'Money', number>;
 * ```
 *
 * `validate` がない場合は裏付け型を推論できないため、`value<'Count', number>('Count')` のように
 * 型引数で指定する。この場合 create は raise を取らない。
 */
export function value<const N extends string, T>(
  name: N,
  options: { readonly validate: (value: T) => string | undefined },
): ValidatedValueFactory<N, T>;
export function value<const N extends string, T>(name: N): PlainValueFactory<N, T>;
export function value<const N extends string, T>(
  name: N,
  options?: { readonly validate: (value: T) => string | undefined },
): ValidatedValueFactory<N, T> | PlainValueFactory<N, T> {
  // ブランドは型上のものなので、実体は値そのもの
  const brand = (value: T) => value as Value<N, T>;
  if (options === undefined) return { create: brand, unsafeFrom: brand };

  const { validate } = options;
  return {
    create: (raise, value) => {
      const reason = validate(value);
      if (reason !== undefined) raise({ type: `Invalid${name}`, reason });
      return brand(value);
    },
    unsafeFrom: brand,
  };
}
