// Testcontainers で PostgreSQL を起動し、同梱のマイグレーション SQL を適用するテスト用ヘルパー
import { readFile } from 'node:fs/promises';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach } from 'vitest';

const migration = new URL('../../postgres/migrations/V1__es_baseline.sql', import.meta.url);

/**
 * テストファイル単位で PostgreSQL コンテナを起動し、各テストの前に指定テーブルを空にする
 *
 * 返すオブジェクトの `pool` は beforeAll の後で使える。
 */
export function usePostgres(options: { readonly truncate: readonly string[] }): {
  readonly pool: Pool;
} {
  let container: StartedPostgreSqlContainer | undefined;
  let pool: Pool | undefined;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:19-alpine').start();
    // 並行 append のテストで同時に接続を取得できるよう、既定(10)より多めにする
    pool = new Pool({ connectionString: container.getConnectionUri(), max: 20 });
    await pool.query(await readFile(migration, 'utf8'));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  beforeEach(async () => {
    await pool?.query(`TRUNCATE ${options.truncate.join(', ')}`);
  });

  return {
    get pool() {
      if (pool === undefined) throw new Error('PostgreSQL コンテナが起動していません');
      return pool;
    },
  };
}
