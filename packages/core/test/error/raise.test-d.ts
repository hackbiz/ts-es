import { describe, expectTypeOf, it } from 'vitest';
import { either, ensure, ensureNotNull, type Raise, type Result } from '../../src/index.ts';

type NotFound = { readonly type: 'NotFound' };
type Invalid = { readonly type: 'Invalid' };
type AppError = NotFound | Invalid;

declare function find(raise: Raise<NotFound>, id: string): number;
declare function validate(raise: Raise<AppError>, input: string): string;

describe('Raise を受け取る関数の呼び出し', () => {
  it('raise を受け取らない関数からは失敗しうる関数を呼べない', () => {
    const withoutRaise = (id: string): number =>
      // @ts-expect-error raise を渡せないので呼び出せない
      find(id);
    expectTypeOf(withoutRaise).toBeFunction();
  });

  it('either の外で Raise を自作して渡すことはできない', () => {
    // @ts-expect-error Raise は either からしか得られない
    find((error: NotFound) => {
      throw error;
    }, 'a');
  });

  it('より広いエラー型の Raise から、狭いエラー型の関数を呼べる', () => {
    expectTypeOf(either((raise: Raise<AppError>) => find(raise, 'a'))).toEqualTypeOf<
      Result<AppError, number>
    >();
  });

  it('狭いエラー型の Raise から、より広いエラーを起こしうる関数は呼べない', () => {
    either((raise: Raise<NotFound>) =>
      // @ts-expect-error Invalid を raise できる文脈ではない
      validate(raise, 'a'),
    );
  });

  it('Raise で宣言していないエラーは raise できない', () => {
    either((raise: Raise<NotFound>) =>
      // @ts-expect-error Invalid は NotFound ではない
      raise({ type: 'Invalid' }),
    );
  });
});

describe('either', () => {
  it('同期ブロックでは Result を返す', () => {
    expectTypeOf(either((raise: Raise<NotFound>) => find(raise, 'a'))).toEqualTypeOf<
      Result<NotFound, number>
    >();
  });

  it('非同期ブロックでは Promise<Result> を返す', () => {
    expectTypeOf(either(async (raise: Raise<NotFound>) => find(raise, 'a'))).toEqualTypeOf<
      Promise<Result<NotFound, number>>
    >();
  });

  it('ok で値とエラーを判別できる', () => {
    const result = either((raise: Raise<NotFound>) => find(raise, 'a'));
    if (result.ok) {
      expectTypeOf(result.value).toEqualTypeOf<number>();
    } else {
      expectTypeOf(result.error).toEqualTypeOf<NotFound>();
    }
  });
});

describe('ensure / ensureNotNull', () => {
  it('ensure は条件で型を絞り込む', () => {
    either((raise: Raise<Invalid>) => {
      const value: string | number = Math.random() > 0.5 ? 'a' : 1;
      ensure(raise, typeof value === 'string', () => ({ type: 'Invalid' }));
      expectTypeOf(value).toEqualTypeOf<string>();
    });
  });

  it('ensure のエラーは Raise の型に合わせる', () => {
    either((raise: Raise<Invalid>) =>
      // @ts-expect-error NotFound は Invalid ではない
      ensure(raise, false, () => ({ type: 'NotFound' })),
    );
  });

  it('ensureNotNull は null と undefined を取り除いた型を返す', () => {
    either((raise: Raise<NotFound>) => {
      const value: string | null | undefined = Math.random() > 0.5 ? 'a' : null;
      expectTypeOf(
        ensureNotNull(raise, value, () => ({ type: 'NotFound' })),
      ).toEqualTypeOf<string>();
    });
  });
});
