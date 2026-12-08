// 移植元: sample-app/build.gradle.kts の verifyDxShowcase タスク
//
// ショーケースであるサンプルアプリに、フレームワークが不要にしたはずの書き方(型アサーション・例外の throw・
// version の手計算)が入り込んでいないことを、テストで恒久的に保証する(issue #10 の完了条件)
import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const CHECKS: readonly (readonly [RegExp, string])[] = [
  [
    /\bas\s+(?:const\b|unknown\b|[A-Za-z_$({[])/,
    '型アサーション(as)。型の絞り込みか satisfies を使うこと',
  ],
  [/(?:^|[=(,:?]\s*)<[A-Za-z_$][\w$.]*>\s*[\w$(]/, '型アサーション(<T>)'],
  [/[\w$)\]]!(?:[.[)\],;:]|\s|$)/, '非 null アサーション(!)。ensureNotNull を使うこと'],
  [/\bthrow\b/, '例外の throw。DomainError を raise すること'],
  [/\bversion\s*[-+]/, 'version の手計算。Awe(dispatchAwe / コマンドバス)に任せること'],
];

/** コメントを取り除く(コメント中の説明文を誤検出しないように) */
const stripComments = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ''))
    .replace(/\/\/.*$/gm, '');

/** 違反を `ファイル:行: 説明` の形で返す */
const violationsIn = (file: string, source: string) =>
  stripComments(source)
    .split('\n')
    .flatMap((line, index) =>
      CHECKS.filter(([pattern]) => pattern.test(line)).map(
        ([, message]) => `${file}:${index + 1}: ${message}`,
      ),
    );

describe('サンプルアプリのショーケース検査', () => {
  it('src に型アサーション・例外の throw・version の手計算がない', async () => {
    const root = new URL('../src/', import.meta.url);
    const files = (await readdir(root, { recursive: true })).filter((file) => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);

    const violations = (
      await Promise.all(
        files.map(async (file) => violationsIn(file, await readFile(new URL(file, root), 'utf8'))),
      )
    ).flat();

    expect(violations).toEqual([]);
  });

  it.each([
    ['const user = value as User;', '型アサーション(as)'],
    ['const events = list as const;', '型アサーション(as)'],
    ['const user = <User>value;', '型アサーション(<T>)'],
    ['return registration!.status;', '非 null アサーション(!)'],
    ["if (failed) throw new Error('x');", '例外の throw'],
    ['const expected = aggregate.version - events.length;', 'version の手計算'],
  ])('違反を検出する: %s', (source, message) => {
    expect(violationsIn('example.ts', source)).toEqual([
      expect.stringContaining(`example.ts:1: ${message}`),
    ]);
  });

  it.each([
    ['// value as User のようなコメントは対象外'],
    ['tx.query<UserReadModel>(\'SELECT is_withdrawn AS "isWithdrawn" FROM users\')'],
    ["if (registration?.status !== 'RESERVED') return;"],
    ['ensure(raise, !user.isWithdrawn, () => error);'],
  ])('違反ではないものは検出しない: %s', (source) => {
    expect(violationsIn('example.ts', source)).toEqual([]);
  });
});
