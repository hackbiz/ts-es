// 移植元: framework-jdbc/src/main/kotlin/com/oghrk/es/projection/impl/jdbc/ExposedProjectionCheckpoint.kt
// (移植元には単体テストが無いため、ProjectionCheckpoint の契約を PostgreSQL で検証する)
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresProjectionCheckpoint } from '../src/index.ts';

describe.runIf(await dockerTestsEnabled())('PostgresProjectionCheckpoint', () => {
  const postgres = usePostgres({ truncate: ['projection_checkpoints'] });
  const setup = () => createPostgresProjectionCheckpoint(createPostgresDatabase(postgres.pool));

  it('処理履歴が無ければ 0 を返す', async () => {
    expect(await setup().getLastProcessedPosition('p1')).toBe(0);
  });

  it('保存したポジションを読み戻せ、再保存で上書きする', async () => {
    const checkpoint = setup();

    await checkpoint.saveCheckpoint('p1', 10);
    await checkpoint.saveCheckpoint('p1', 25);
    await checkpoint.saveCheckpoint('p2', 3);

    expect(await checkpoint.getLastProcessedPosition('p1')).toBe(25);
    expect(await checkpoint.getAllCheckpoints()).toEqual(
      new Map([
        ['p1', 25],
        ['p2', 3],
      ]),
    );
  });

  it('削除すると 0 に戻る', async () => {
    const checkpoint = setup();
    await checkpoint.saveCheckpoint('p1', 10);

    await checkpoint.deleteCheckpoint('p1');

    expect(await checkpoint.getLastProcessedPosition('p1')).toBe(0);
    expect(await checkpoint.getAllCheckpoints()).toEqual(new Map());
  });
});
