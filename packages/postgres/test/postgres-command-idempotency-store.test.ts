// 移植元: framework-jdbc/src/test/kotlin/com/oghrk/es/command/impl/jdbc/ExposedCommandIdempotencyStoreTest.kt
import { CommandId } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresCommandIdempotencyStore, createPostgresDatabase } from '../src/index.ts';

describe.runIf(await dockerTestsEnabled())('PostgresCommandIdempotencyStore', () => {
  const postgres = usePostgres({ truncate: ['command_idempotency'] });
  const setup = () => createPostgresCommandIdempotencyStore(createPostgresDatabase(postgres.pool));

  describe('isProcessed / markProcessed', () => {
    it('未記録の commandId は false、記録後は true を返す', async () => {
      const store = setup();
      const commandId = CommandId.generate();

      expect(await store.isProcessed(commandId)).toBe(false);

      await store.markProcessed(commandId);

      expect(await store.isProcessed(commandId)).toBe(true);
    });

    it('異なる commandId は互いに影響しない', async () => {
      const store = setup();
      const first = CommandId.generate();
      const second = CommandId.generate();

      await store.markProcessed(first);

      expect(await store.isProcessed(first)).toBe(true);
      expect(await store.isProcessed(second)).toBe(false);
    });
  });

  describe('markProcessed の冪等性', () => {
    it('同一 commandId を二重記録しても例外を投げず、1 行のまま', async () => {
      const store = setup();
      const commandId = CommandId.generate();

      await store.markProcessed(commandId);
      await store.markProcessed(commandId);

      expect(await store.isProcessed(commandId)).toBe(true);
      const { rows } = await postgres.pool.query(
        'SELECT count(*) AS count FROM command_idempotency',
      );
      expect(Number(rows[0].count)).toBe(1);
    });
  });
});
