// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/core/error/RaiseExtensions.kt
// 移植元に専用のテストはないため、Arrow の Raise / either の挙動を仕様としてテストする
import { describe, expect, it } from 'vitest';
import { either, ensure, ensureNotNull, type Raise } from '../../src/index.ts';

type NotFound = { readonly type: 'NotFound'; readonly id: string };
type Invalid = { readonly type: 'Invalid'; readonly reason: string };

const notFound = (id: string): NotFound => ({ type: 'NotFound', id });
const invalid = (reason: string): Invalid => ({ type: 'Invalid', reason });

const tick = () => Promise.resolve();

describe('either(同期)', () => {
  it('ブロックが正常終了すると ok を返す', () => {
    const result = either((_: Raise<NotFound>) => 42);

    expect(result).toEqual({ ok: true, value: 42 });
  });

  it('raise するとエラーを返し、以降の処理を実行しない', () => {
    let reached = false;

    const result = either((raise: Raise<NotFound>) => {
      raise(notFound('a'));
      reached = true;
    });

    expect(result).toEqual({ ok: false, error: notFound('a') });
    expect(reached).toBe(false);
  });

  it('raise 以外の例外はそのまま投げ直す', () => {
    const failure = new Error('boom');

    expect(() =>
      either((_: Raise<NotFound>) => {
        throw failure;
      }),
    ).toThrow(failure);
  });

  it('finally ブロックは raise でも実行される', () => {
    const steps: string[] = [];

    const result = either((raise: Raise<NotFound>) => {
      try {
        raise(notFound('a'));
      } finally {
        steps.push('finally');
      }
    });

    expect(result.ok).toBe(false);
    expect(steps).toEqual(['finally']);
  });
});

describe('either(非同期)', () => {
  it('Promise を返すブロックでは Promise<Result> を返す', async () => {
    const result = await either(async (_: Raise<NotFound>) => {
      await tick();
      return 42;
    });

    expect(result).toEqual({ ok: true, value: 42 });
  });

  it('await の後で raise してもエラーを返す', async () => {
    const result = await either(async (raise: Raise<NotFound>) => {
      await tick();
      return raise(notFound('a'));
    });

    expect(result).toEqual({ ok: false, error: notFound('a') });
  });

  it('raise 以外の例外では reject する', async () => {
    const failure = new Error('boom');

    await expect(
      either(async (_: Raise<NotFound>) => {
        await tick();
        throw failure;
      }),
    ).rejects.toThrow(failure);
  });
});

describe('入れ子の either', () => {
  it('内側の raise は内側の either で止まる', () => {
    const result = either((_: Raise<Invalid>) => {
      const inner = either((raise: Raise<NotFound>) => raise(notFound('a')));
      return inner.ok ? 'found' : inner.error.type;
    });

    expect(result).toEqual({ ok: true, value: 'NotFound' });
  });

  it('外側の raise は内側の either を素通りして外側に届く', () => {
    const result = either((outer: Raise<Invalid>) =>
      either((_: Raise<NotFound>) => outer(invalid('外側'))),
    );

    expect(result).toEqual({ ok: false, error: invalid('外側') });
  });
});

describe('raise シグナルの誤用', () => {
  it('try/catch でシグナルを握りつぶしてブロックが正常終了すると例外を投げる', () => {
    expect(() =>
      either((raise: Raise<NotFound>) => {
        try {
          raise(notFound('a'));
        } catch {
          // シグナルを握りつぶす
        }
        return 'continued';
      }),
    ).toThrow(/握りつぶされました/);
  });

  it('非同期ブロックでシグナルを握りつぶした場合は reject する', async () => {
    await expect(
      either(async (raise: Raise<NotFound>) => {
        await tick();
        try {
          raise(notFound('a'));
        } catch {
          // シグナルを握りつぶす
        }
        return 'continued';
      }),
    ).rejects.toThrow(/握りつぶされました/);
  });

  it('握りつぶした例外の cause に最初に raise したエラーを持つ', () => {
    let thrown: unknown;
    try {
      either((raise: Raise<NotFound>) => {
        try {
          raise(notFound('a'));
        } catch {
          // シグナルを握りつぶす
        }
      });
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ cause: notFound('a') });
  });

  it('扱わない例外を再 throw する catch では通常どおりエラーを返す', () => {
    const result = either((raise: Raise<NotFound>) => {
      try {
        raise(notFound('a'));
      } catch (e) {
        if (e instanceof RangeError) return 'recovered';
        throw e;
      }
    });

    expect(result).toEqual({ ok: false, error: notFound('a') });
  });

  it('either の終了後に raise を呼ぶと例外を投げる', () => {
    let leaked: Raise<NotFound> | undefined;
    either((raise: Raise<NotFound>) => {
      leaked = raise;
    });

    expect(() => leaked?.(notFound('a'))).toThrow(/either の外/);
  });

  it('非同期の either が終了した後に raise を呼ぶと例外を投げる', async () => {
    let leaked: Raise<NotFound> | undefined;
    await either(async (raise: Raise<NotFound>) => {
      await tick();
      leaked = raise;
    });

    expect(() => leaked?.(notFound('a'))).toThrow(/either の外/);
  });
});

describe('ensure', () => {
  it('条件が true のとき何もしない', () => {
    const result = either((raise: Raise<Invalid>) => {
      ensure(raise, true, () => invalid('never'));
      return 'ok';
    });

    expect(result).toEqual({ ok: true, value: 'ok' });
  });

  it('条件が false のときエラーを raise する', () => {
    const result = either((raise: Raise<Invalid>) => {
      ensure(raise, false, () => invalid('負の値'));
      return 'ok';
    });

    expect(result).toEqual({ ok: false, error: invalid('負の値') });
  });

  it('条件が true のときエラーを生成しない', () => {
    let built = false;

    either((raise: Raise<Invalid>) =>
      ensure(raise, true, () => {
        built = true;
        return invalid('never');
      }),
    );

    expect(built).toBe(false);
  });
});

describe('ensureNotNull', () => {
  const find = <T>(value: T): T | null | undefined => value;

  it('値が存在すればその値を返す', () => {
    const result = either((raise: Raise<NotFound>) =>
      ensureNotNull(raise, find('value'), () => notFound('a')),
    );

    expect(result).toEqual({ ok: true, value: 'value' });
  });

  it.each([null, undefined])('値が %s のときエラーを raise する', (value) => {
    const result = either((raise: Raise<NotFound>) =>
      ensureNotNull(raise, value, () => notFound('a')),
    );

    expect(result).toEqual({ ok: false, error: notFound('a') });
  });

  it('0 や空文字列は値として扱う', () => {
    const result = either((raise: Raise<NotFound>) => [
      ensureNotNull(raise, find(0), () => notFound('a')),
      ensureNotNull(raise, find(''), () => notFound('b')),
    ]);

    expect(result).toEqual({ ok: true, value: [0, ''] });
  });
});
