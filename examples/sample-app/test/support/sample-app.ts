// 移植元:
// - sample-app/src/test/kotlin/com/oghrk/sample/integration/IntegrationTestFixture.kt
// - sample-app/src/test/kotlin/com/oghrk/sample/integration/RaiseTestSupport.kt
//
// 移植元はテストごとに SQLite のファイルを作る。ここではテストファイルごとに PostgreSQL コンテナを起動し、
// フレームワークとサンプルアプリのマイグレーションを適用して、テストごとにテーブルを空にする
import { type DomainError, either, type Raise } from '@ts-es/core';
import { createPostgresDatabase } from '@ts-es/postgres';
import { expect } from 'vitest';
import { usePostgres } from '../../../../packages/testing/fixtures/postgres.ts';
import { registerUserCommand } from '../../src/application/command/user.ts';
import type { UserId } from '../../src/domain/model/user/values.ts';
import { createSampleApp, type SampleApp, type SampleAppOptions } from '../../src/sample-app.ts';

/** サンプルアプリのマイグレーション(Read Model のテーブル) */
export const sampleMigration = new URL(
  '../../migrations/V1__sample_read_model.sql',
  import.meta.url,
);

/**
 * テストファイル単位で PostgreSQL を起動し、サンプルアプリを作る関数を返す
 *
 * 返す関数は beforeAll の後で使える。
 */
export function useSampleApp(): {
  readonly sampleApp: (options?: Omit<SampleAppOptions, 'database'>) => SampleApp;
  readonly postgres: ReturnType<typeof usePostgres>;
} {
  const postgres = usePostgres({
    truncate: [
      'events',
      'event_global_sequence',
      'outbox',
      'users',
      'friend_requests',
      'friendships',
      'diaries',
    ],
    migrations: [sampleMigration],
  });
  return {
    postgres,
    sampleApp: (options = {}) =>
      createSampleApp({ database: createPostgresDatabase(postgres.pool), ...options }),
  };
}

/** コマンドを dispatch し、成功していることを確かめて結果を返す */
export async function dispatchOk<R>(
  dispatch: (raise: Raise<DomainError>) => Promise<R>,
): Promise<R> {
  const result = await either(dispatch);
  if (!result.ok) expect.fail(`コマンドが失敗しました: ${JSON.stringify(result.error)}`);
  return result.value;
}

/** ユーザーを登録し、そのユーザーの ID を返す */
export async function registerUser(app: SampleApp, email: string, name: string): Promise<UserId> {
  const awe = await dispatchOk((raise) =>
    app.commandBus.dispatch(raise, registerUserCommand({ email, name })),
  );
  return awe.aggregate.userId;
}
