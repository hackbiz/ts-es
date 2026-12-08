// README の Getting Started(最小構成)が、README の手順だけで動くことを検証する(issue #10 の完了条件)
//
// - README のコードブロックが main.ts と同じであること(README を直したら main.ts も直す)
// - README のインストールのコマンドが main.ts の import するパッケージをすべて含むこと
// - README の手順どおり、PostgreSQL に同梱のマイグレーションを適用してから `node main.ts` を実行すると、
//   期待どおりの結果を出力すること(ビルド済みの dist を使うため、`pnpm build` の後に実行する)
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { dockerTestsEnabled } from '@ts-es/testing';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { endPool } from '../../../packages/testing/fixtures/postgres.ts';

const projectDir = new URL('../', import.meta.url);
const readme = await readFile(new URL('../../README.md', projectDir), 'utf8');
const mainSource = await readFile(new URL('main.ts', projectDir), 'utf8');
const dockerEnabled = await dockerTestsEnabled();

/** README の `<!-- getting-started:<name> -->` の直後のコードブロックを返す */
function codeBlockAfter(name: string): string {
  const marker = `<!-- getting-started:${name} -->`;
  const start = readme.indexOf(marker);
  expect(start, `README に ${marker} がありません`).toBeGreaterThanOrEqual(0);
  const block = /```\w*\n([\s\S]*?)```/.exec(readme.slice(start + marker.length));
  expect(block, `README の ${marker} の後にコードブロックがありません`).not.toBeNull();
  return block?.[1] ?? '';
}

describe('README の Getting Started', () => {
  it('README のコードブロックは main.ts と同じ', () => {
    expect(codeBlockAfter('main.ts')).toBe(mainSource);
  });

  it('インストールのコマンドが main.ts の import するパッケージをすべて含む', () => {
    const installed = codeBlockAfter('install').trim().split(/\s+/).slice(2);
    const imported = new Set(
      [...mainSource.matchAll(/from '([^'.][^']*)'/g)].map(([, specifier]) => specifier),
    );
    expect(installed.toSorted()).toEqual([...imported].toSorted());
  });

  describe.runIf(dockerEnabled)('README の手順で実行する', () => {
    it('マイグレーションを適用した PostgreSQL で main.ts が動く', async () => {
      // README の手順と同じく、インストールしたパッケージに同梱のマイグレーションを適用する
      const migrationPath = /< (\S+\.sql)/.exec(codeBlockAfter('database'))?.[1];
      expect(migrationPath).toBeDefined();
      const migration = await readFile(new URL(migrationPath ?? '', projectDir), 'utf8');

      const container = await new PostgreSqlContainer('postgres:19-alpine').start();
      try {
        const pool = new Pool({ connectionString: container.getConnectionUri() });
        await pool.query(migration);
        await endPool(pool);

        const { stdout } = await promisify(execFile)(process.execPath, ['main.ts'], {
          cwd: fileURLToPath(projectDir),
          env: { ...process.env, DATABASE_URL: container.getConnectionUri() },
        });

        expect(stdout).toContain("owner: 'Alice'");
        expect(stdout).toContain('balance: 100');
        expect(stdout).toContain('version: 2');
        expect(stdout).toContain("error: { type: 'InvalidAmount', amount: -1 }");
      } finally {
        await container.stop();
      }
    }, 120_000);
  });
});
