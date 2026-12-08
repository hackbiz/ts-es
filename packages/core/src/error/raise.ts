// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/core/error/RaiseExtensions.kt
// と Arrow の Raise / either

declare const raiseBrand: unique symbol;

/**
 * 型 `E` のエラーで計算を中断する能力
 *
 * 失敗しうる関数は `raise: Raise<E>` を第1引数に取る。`Raise` は {@link either} からしか得られず、
 * 自作の関数を渡すことはできない。`Raise<AppError>` は `Raise<NotFound>` として渡せる(反変)が、
 * 逆はできない。
 *
 * ```ts
 * const parse = (raise: Raise<Invalid>, input: string): number => {
 *   const value = Number(input);
 *   ensure(raise, Number.isInteger(value), () => ({ type: 'Invalid', input }));
 *   return value;
 * };
 * ```
 */
export interface Raise<in E> {
  (error: E): never;
  readonly [raiseBrand]: true;
}

export type Ok<A> = { readonly ok: true; readonly value: A };
export type Err<E> = { readonly ok: false; readonly error: E };

/** {@link either} の結果。`ok` で判別する */
export type Result<E, A> = Ok<A> | Err<E>;

/**
 * raise が投げるシグナル
 *
 * 発行元の either のスコープを持ち、そのスコープの either だけが受け取る。
 * 制御フローにのみ使うため、スタックトレースを持たないよう Error を継承しない。
 */
class RaiseSignal {
  readonly scope: RaiseScope;
  readonly error: unknown;

  constructor(scope: RaiseScope, error: unknown) {
    this.scope = scope;
    this.error = error;
  }
}

type RaiseScope = {
  active: boolean;
  raised: { readonly error: unknown } | undefined;
};

/**
 * `raise` を受け取るブロックを実行し、結果を {@link Result} で返す
 *
 * - ブロックが値を返すと `{ ok: true, value }`、`raise(error)` すると `{ ok: false, error }`
 * - ブロックが Promise を返すと `Promise<Result>` を返す
 * - raise 以外の例外はそのまま投げ直す
 * - 入れ子の either では、各 `raise` は自分を発行した either にだけ届く
 *
 * raise はシグナルを throw して中断するため、ブロック内の `try/catch` は catch した値が
 * 自分の扱う例外でなければ再 throw すること。raise されたのにシグナルが握りつぶされて
 * ブロックが正常終了した場合、either は誤用として例外を投げる(`cause` に raise したエラー)。
 * エラーから回復したい場合は、内側で either を使って Result を分岐する。
 *
 * either の終了後に `raise` を呼んだ場合も誤用として例外を投げる。
 */
export function either<E>(block: (raise: Raise<E>) => never): Result<E, never>;
export function either<E, A>(block: (raise: Raise<E>) => PromiseLike<A>): Promise<Result<E, A>>;
export function either<E, A>(block: (raise: Raise<E>) => A): Result<E, A>;
export function either<E, A>(
  block: (raise: Raise<E>) => A | PromiseLike<A>,
): Result<E, A> | Promise<Result<E, A>> {
  const scope: RaiseScope = { active: true, raised: undefined };
  const raise = (error: E): never => {
    if (!scope.active) {
      throw new Error(
        'either の外で raise が呼ばれました。Raise をブロックの外へ持ち出さないでください',
      );
    }
    scope.raised ??= { error };
    throw new RaiseSignal(scope, error);
  };

  let value: A | PromiseLike<A>;
  try {
    // Raise のブランドは型上のものなので、実体は raise 関数そのもの
    value = block(raise as Raise<E>);
  } catch (thrown) {
    return fail(scope, thrown);
  }
  if (isPromiseLike(value)) {
    return Promise.resolve(value).then(
      (resolved) => succeed(scope, resolved),
      (thrown: unknown) => fail(scope, thrown),
    );
  }
  return succeed(scope, value);
}

function succeed<E, A>(scope: RaiseScope, value: A): Result<E, A> {
  scope.active = false;
  if (scope.raised !== undefined) {
    throw new Error(
      'raise シグナルが try/catch で握りつぶされました。catch した値は自分の扱う例外でなければ再 throw してください',
      { cause: scope.raised.error },
    );
  }
  return { ok: true, value };
}

function fail<E, A>(scope: RaiseScope, thrown: unknown): Result<E, A> {
  scope.active = false;
  if (thrown instanceof RaiseSignal && thrown.scope === scope) {
    // シグナルはこのスコープの raise(型は E)からのみ生成される
    return { ok: false, error: thrown.error as E };
  }
  throw thrown;
}

/**
 * catch した値が raise のシグナルかどうか
 *
 * ライブラリ内の try/catch で、シグナルを他の例外と区別して再 throw するために使う(公開しない)。
 */
export function isRaiseSignal(thrown: unknown): boolean {
  return thrown instanceof RaiseSignal;
}

function isPromiseLike<A>(value: A | PromiseLike<A>): value is PromiseLike<A> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  );
}

/** 条件が満たされない場合にエラーを raise する */
export function ensure<E>(
  raise: Raise<E>,
  condition: boolean,
  error: NoInfer<() => E>,
): asserts condition {
  if (!condition) raise(error());
}

/** 値が null / undefined の場合にエラーを raise し、そうでなければ値を返す */
export function ensureNotNull<E, A>(
  raise: Raise<E>,
  value: A,
  error: NoInfer<() => E>,
): NonNullable<A> {
  if (value === null || value === undefined) raise(error());
  return value;
}
