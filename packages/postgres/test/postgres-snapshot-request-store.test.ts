// 移植元: framework-jdbc/src/main/kotlin/com/oghrk/es/store/impl/jdbc/ExposedSnapshotRequestStore.kt
// (移植元には統合テストが無いため、SnapshotRequestStore の契約を PostgreSQL のコンテナで検証する)
import { snapshotRequest } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresSnapshotRequestStore } from '../src/index.ts';

describe.runIf(await dockerTestsEnabled())('PostgresSnapshotRequestStore', () => {
  const postgres = usePostgres({ truncate: ['snapshot_requests'] });
  const setup = () => createPostgresSnapshotRequestStore(createPostgresDatabase(postgres.pool));

  const at = (minutes: number) => new Date(Date.UTC(2024, 0, 1, 0, minutes));
  const request = (
    aggregateId: string,
    init: { aggregateVersion?: number; createdAt?: Date } = {},
  ) =>
    snapshotRequest({
      aggregateId,
      aggregateType: 'Counter',
      aggregateVersion: init.aggregateVersion ?? 1,
      ...(init.createdAt !== undefined && { createdAt: init.createdAt }),
    });

  /** 集約IDでリクエストを1件取得する(PENDING 以外も含む) */
  const findByAggregateId = async (aggregateId: string) => {
    const { rows } = await postgres.pool.query(
      `SELECT id, status, retry_count, aggregate_version, error_message,
              processed_at AT TIME ZONE 'UTC' AS processed_at
       FROM snapshot_requests WHERE aggregate_id = $1`,
      [aggregateId],
    );
    return rows[0];
  };

  describe('save / findPending', () => {
    it('保存したリクエストを PENDING として取得できる', async () => {
      const store = setup();
      const saved = request('agg-1', { aggregateVersion: 3, createdAt: at(1) });

      await store.save(saved);

      expect(await store.findPending()).toEqual([
        {
          id: saved.id,
          aggregateId: 'agg-1',
          aggregateType: 'Counter',
          aggregateVersion: 3,
          status: 'PENDING',
          retryCount: 0,
          createdAt: at(1),
        },
      ]);
    });

    it('同じ (aggregateId, aggregateType) は最新のリクエストで上書きし、失敗の記録を消す', async () => {
      const store = setup();
      const first = request('agg-1', { aggregateVersion: 1 });
      await store.save(first);
      await store.markAsFailed(first.id, 'boom');
      const second = request('agg-1', { aggregateVersion: 2 });

      await store.save(second);

      expect(await store.findPending()).toEqual([
        expect.objectContaining({ id: second.id, aggregateVersion: 2, retryCount: 0 }),
      ]);
      expect((await findByAggregateId('agg-1')).error_message).toBeNull();
    });

    it('PENDING のリクエストだけを作成順に limit 件まで返す', async () => {
      const store = setup();
      const requests = [2, 0, 1, 3].map((minutes) =>
        request(`agg-${minutes}`, { createdAt: at(minutes) }),
      );
      for (const saved of requests) await store.save(saved);
      await store.markAsProcessed(requests[2]?.id ?? '');

      const pending = await store.findPending(2);

      expect(pending.map((found) => found.aggregateId)).toEqual(['agg-0', 'agg-2']);
    });
  });

  describe('markAsProcessed', () => {
    it('PROCESSED にして処理時刻を記録する', async () => {
      const store = setup();
      const saved = request('agg-1');
      await store.save(saved);

      await store.markAsProcessed(saved.id);

      expect(await findByAggregateId('agg-1')).toMatchObject({
        status: 'PROCESSED',
        processed_at: expect.any(Date),
      });
      expect(await store.findPending()).toEqual([]);
    });
  });

  describe('markAsFailed', () => {
    it('retryCount を増やして PENDING のまま残し、上限を超えたら DEAD にする', async () => {
      const store = setup();
      const saved = request('agg-1');
      await store.save(saved);

      await store.markAsFailed(saved.id, 'first', 2);
      expect(await store.findPending()).toEqual([
        expect.objectContaining({ retryCount: 1, errorMessage: 'first' }),
      ]);

      await store.markAsFailed(saved.id, 'second', 2);
      await store.markAsFailed(saved.id, 'third', 2);

      expect(await findByAggregateId('agg-1')).toMatchObject({
        status: 'DEAD',
        retry_count: 3,
        error_message: 'third',
      });
      expect(await store.findPending()).toEqual([]);
    });

    it('maxRetryCount の既定は 3', async () => {
      const store = setup();
      const saved = request('agg-1');
      await store.save(saved);

      for (let i = 0; i < 3; i++) await store.markAsFailed(saved.id, 'boom');
      expect((await findByAggregateId('agg-1')).status).toBe('PENDING');

      await store.markAsFailed(saved.id, 'boom');
      expect((await findByAggregateId('agg-1')).status).toBe('DEAD');
    });

    it('PENDING 以外のリクエストは変更しない', async () => {
      const store = setup();
      const saved = request('agg-1');
      await store.save(saved);
      await store.markAsProcessed(saved.id);

      await store.markAsFailed(saved.id, 'late failure');

      expect(await findByAggregateId('agg-1')).toMatchObject({
        status: 'PROCESSED',
        retry_count: 0,
        error_message: null,
      });
    });
  });

  describe('deleteProcessed', () => {
    it('指定時刻より前に処理済みになったリクエストだけを削除する', async () => {
      const store = setup();
      const processed = request('processed');
      await store.save(processed);
      await store.save(request('pending'));
      await store.markAsProcessed(processed.id);

      await store.deleteProcessed(new Date(Date.now() - 60_000));
      expect(await findByAggregateId('processed')).toBeDefined();

      await store.deleteProcessed(new Date(Date.now() + 60_000));
      expect(await findByAggregateId('processed')).toBeUndefined();
      expect(await findByAggregateId('pending')).toBeDefined();
    });
  });
});
