// Testcontainers で PostgreSQL を起動し、同梱のマイグレーション SQL を適用するテスト用ヘルパー
import { readFile } from 'node:fs/promises';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { getContainerRuntimeClient } from 'testcontainers';
import { afterAll, beforeAll, beforeEach } from 'vitest';

const migration = new URL('../../postgres/migrations/V1__es_baseline.sql', import.meta.url);

/**
 * Pool を閉じ、すべての接続の切断の完了を待つ
 *
 * `pool.end()` は接続を Pool から外した時点で解決し、切断の完了を待たない。直後にコンテナを
 * 止めると、切断中の接続がサーバーの終了(57P01)を受けて未処理の error になるため、
 * すべての接続の `remove` を待つ。
 */
export async function endPool(pool: Pool): Promise<void> {
  const connections = pool.totalCount;
  const removed = new Promise<void>((resolve) => {
    let count = 0;
    if (connections === 0) resolve();
    pool.on('remove', () => {
      count++;
      if (count === connections) resolve();
    });
  });
  await pool.end();
  await removed;
}

/**
 * テストファイル単位で PostgreSQL コンテナを起動し、各テストの前に指定テーブルを空にする
 *
 * 同梱のマイグレーション SQL の後に `migrations`(アプリケーション自身のテーブルなど)を順に適用する。
 * 返すオブジェクトのプロパティとメソッドは beforeAll の後で使える。
 */
export function usePostgres(options: {
  readonly truncate: readonly string[];
  readonly migrations?: readonly URL[];
}): {
  readonly pool: Pool;
  /** 起動したコンテナの接続文字列(別の Pool = 別プロセス相当の接続を作る場合に使う) */
  readonly connectionString: string;
  /** コンテナを一時停止する(サーバーが応答しなくなる。接続は切れない) */
  pause(): Promise<void>;
  /** 一時停止したコンテナを再開する */
  unpause(): Promise<void>;
} {
  let container: StartedPostgreSqlContainer | undefined;
  let pool: Pool | undefined;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:19-alpine').start();
    // 並行 append のテストで同時に接続を取得できるよう、既定(10)より多めにする
    pool = new Pool({ connectionString: container.getConnectionUri(), max: 20 });
    for (const file of [migration, ...(options.migrations ?? [])]) {
      await pool.query(await readFile(file, 'utf8'));
    }
  }, 120_000);

  afterAll(async () => {
    if (pool !== undefined) await endPool(pool);
    await container?.stop();
  });

  beforeEach(async () => {
    await pool?.query(`TRUNCATE ${options.truncate.join(', ')}`);
  });

  const started = () => {
    if (container === undefined) throw new Error('PostgreSQL コンテナが起動していません');
    return container;
  };
  const docker = async () =>
    (await getContainerRuntimeClient()).container.getById(started().getId());

  return {
    get pool() {
      if (pool === undefined) throw new Error('PostgreSQL コンテナが起動していません');
      return pool;
    },
    get connectionString() {
      return started().getConnectionUri();
    },
    pause: async () => {
      await (await docker()).pause();
    },
    unpause: async () => {
      await (await docker()).unpause();
    },
  };
}
