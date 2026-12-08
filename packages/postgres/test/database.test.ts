// 移植元: なし(Exposed の suspendTransaction / inTopLevelSuspendTransaction の挙動を
// AsyncLocalStorage で再現するため、その契約を検証する)
import { either } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase } from '../src/index.ts';

describe.runIf(await dockerTestsEnabled())('PostgresDatabase.transaction', () => {
  const postgres = usePostgres({ truncate: ['command_idempotency'] });

  const insert = (id: string) =>
    [
      'INSERT INTO command_idempotency (command_id, processed_at) VALUES ($1, now())',
      [id],
    ] as const;
  const ids = async () =>
    (
      await postgres.pool.query<{ command_id: string }>(
        'SELECT command_id FROM command_idempotency ORDER BY command_id',
      )
    ).rows.map((row) => row.command_id);

  describe('単独のトランザクション', () => {
    it('ブロックが正常終了するとコミットし、ブロックの戻り値を返す', async () => {
      const database = createPostgresDatabase(postgres.pool);

      const result = await database.transaction(async (tx) => {
        await tx.query(...insert('a'));
        return 'done';
      });

      expect(result).toBe('done');
      expect(await ids()).toEqual(['a']);
    });

    it('ブロックが例外を投げるとロールバックし、例外をそのまま伝える', async () => {
      const database = createPostgresDatabase(postgres.pool);
      const boom = new Error('boom');

      await expect(
        database.transaction(async (tx) => {
          await tx.query(...insert('a'));
          throw boom;
        }),
      ).rejects.toBe(boom);

      expect(await ids()).toEqual([]);
    });

    it('ブロックが raise するとロールバックし、エラーは either に届く', async () => {
      const database = createPostgresDatabase(postgres.pool);

      const result = await either((raise) =>
        database.transaction(async (tx) => {
          await tx.query(...insert('a'));
          return raise({ type: 'Failed' });
        }),
      );

      expect(result).toEqual({ ok: false, error: { type: 'Failed' } });
      expect(await ids()).toEqual([]);
    });

    it('query は行を返す', async () => {
      const database = createPostgresDatabase(postgres.pool);

      const rows = await database.transaction((tx) =>
        tx.query<{ answer: number }>('SELECT 42 AS answer'),
      );

      expect(rows).toEqual([{ answer: 42 }]);
    });

    it('isolationLevel を指定するとその分離レベルで開始する', async () => {
      const database = createPostgresDatabase(postgres.pool);

      const rows = await database.transaction(
        (tx) => tx.query<{ transaction_isolation: string }>('SHOW transaction_isolation'),
        { isolationLevel: 'REPEATABLE READ' },
      );

      expect(rows).toEqual([{ transaction_isolation: 'repeatable read' }]);
    });

    it('終了したトランザクションで query を呼ぶと例外を投げる', async () => {
      const database = createPostgresDatabase(postgres.pool);
      const escaped = await database.transaction(async (tx) => tx);

      await expect(escaped.query('SELECT 1')).rejects.toThrow(/終了したトランザクション/);
    });
  });

  describe('トランザクションの伝播(reuse-or-create)', () => {
    it('進行中のトランザクションがあれば、入れ子の transaction はそれに参加する', async () => {
      const database = createPostgresDatabase(postgres.pool);

      await database.transaction(async (outer) => {
        await database.transaction((inner) => inner.query(...insert('a')));
        // 内側は同じトランザクションなので、外側から見えるがまだコミットされていない
        expect(await outer.query('SELECT 1 FROM command_idempotency')).toHaveLength(1);
        expect(await ids()).toEqual([]);
      });

      expect(await ids()).toEqual(['a']);
    });

    it('外側が失敗すると、入れ子の transaction での書き込みもロールバックされる', async () => {
      const database = createPostgresDatabase(postgres.pool);

      await expect(
        database.transaction(async () => {
          await database.transaction((tx) => tx.query(...insert('a')));
          throw new Error('outer failed');
        }),
      ).rejects.toThrow('outer failed');

      expect(await ids()).toEqual([]);
    });

    it('並行する非同期処理は、それぞれ自分のトランザクションに参加する', async () => {
      const database = createPostgresDatabase(postgres.pool);
      const pids = (id: string) =>
        database.transaction(async () => {
          const pid = () =>
            database.transaction((tx) =>
              tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'),
            );
          await database.transaction((tx) => tx.query(...insert(id)));
          return [(await pid())[0]?.pid, (await pid())[0]?.pid];
        });

      const [a, b] = await Promise.all([pids('a'), pids('b')]);

      expect(a?.[0]).toBe(a?.[1]);
      expect(b?.[0]).toBe(b?.[1]);
      expect(a?.[0]).not.toBe(b?.[0]);
      expect(await ids()).toEqual(['a', 'b']);
    });

    it('topLevel を指定すると、進行中のトランザクションに参加せず独立してコミットする', async () => {
      const database = createPostgresDatabase(postgres.pool);

      await expect(
        database.transaction(async () => {
          await database.transaction((tx) => tx.query(...insert('independent')), {
            topLevel: true,
          });
          await database.transaction((tx) => tx.query(...insert('joined')));
          throw new Error('outer failed');
        }),
      ).rejects.toThrow('outer failed');

      expect(await ids()).toEqual(['independent']);
    });

    it('別の PostgresDatabase のトランザクションには参加しない', async () => {
      const first = createPostgresDatabase(postgres.pool);
      const second = createPostgresDatabase(postgres.pool);

      await expect(
        first.transaction(async () => {
          await second.transaction((tx) => tx.query(...insert('second')));
          throw new Error('first failed');
        }),
      ).rejects.toThrow('first failed');

      expect(await ids()).toEqual(['second']);
    });
  });
});
