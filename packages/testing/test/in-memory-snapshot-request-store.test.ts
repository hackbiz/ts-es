// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemorySnapshotRequestStore.kt
// (移植元には単体テストが無いため、SnapshotRequestStore の契約を検証する)
import { snapshotRequest } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { createInMemorySnapshotRequestStore } from '../src/index.ts';

const at = (minutes: number) => new Date(Date.UTC(2024, 0, 1, 0, minutes));

describe('createInMemorySnapshotRequestStore', () => {
  describe('save', () => {
    it('PENDING のリクエストとして記録する', async () => {
      const store = createInMemorySnapshotRequestStore();
      const request = snapshotRequest({
        aggregateId: 'agg-1',
        aggregateType: 'Counter',
        aggregateVersion: 3,
      });

      await store.save(request);

      expect(store.findByAggregateId('agg-1')).toEqual({
        ...request,
        status: 'PENDING',
        retryCount: 0,
      });
    });

    it('同じ (aggregateId, aggregateType) は最新のリクエストで上書きし、失敗の記録を消す', async () => {
      const store = createInMemorySnapshotRequestStore();
      const first = snapshotRequest({
        aggregateId: 'agg-1',
        aggregateType: 'Counter',
        aggregateVersion: 1,
      });
      await store.save(first);
      await store.markAsFailed(first.id, 'boom');

      await store.save(
        snapshotRequest({ aggregateId: 'agg-1', aggregateType: 'Counter', aggregateVersion: 2 }),
      );

      expect(store.size()).toBe(1);
      const request = store.findByAggregateId('agg-1');
      expect(request).toMatchObject({ aggregateVersion: 2, status: 'PENDING', retryCount: 0 });
      expect(request?.errorMessage).toBeUndefined();
    });

    it('aggregateType が異なれば別のリクエストとして記録する', async () => {
      const store = createInMemorySnapshotRequestStore();

      await store.save(
        snapshotRequest({ aggregateId: 'agg-1', aggregateType: 'Counter', aggregateVersion: 1 }),
      );
      await store.save(
        snapshotRequest({ aggregateId: 'agg-1', aggregateType: 'Order', aggregateVersion: 1 }),
      );

      expect(store.size()).toBe(2);
    });
  });

  describe('findPending', () => {
    it('PENDING のリクエストだけを作成順に limit 件まで返す', async () => {
      const store = createInMemorySnapshotRequestStore();
      const requests = [2, 0, 1, 3].map((minutes) =>
        snapshotRequest({
          aggregateId: `agg-${minutes}`,
          aggregateType: 'Counter',
          aggregateVersion: 1,
          createdAt: at(minutes),
        }),
      );
      for (const request of requests) await store.save(request);
      await store.markAsProcessed(requests[2]?.id ?? '');

      const pending = await store.findPending(2);

      expect(pending.map((request) => request.aggregateId)).toEqual(['agg-0', 'agg-2']);
    });
  });

  describe('markAsProcessed', () => {
    it('PROCESSED にして処理時刻を記録する', async () => {
      const store = createInMemorySnapshotRequestStore();
      const request = snapshotRequest({
        aggregateId: 'agg-1',
        aggregateType: 'Counter',
        aggregateVersion: 1,
      });
      await store.save(request);

      await store.markAsProcessed(request.id);

      expect(store.findByAggregateId('agg-1')).toMatchObject({
        status: 'PROCESSED',
        processedAt: expect.any(Date),
      });
      expect(await store.findPending()).toEqual([]);
    });
  });

  describe('markAsFailed', () => {
    it('retryCount を増やして PENDING のまま残し、上限を超えたら DEAD にする', async () => {
      const store = createInMemorySnapshotRequestStore();
      const request = snapshotRequest({
        aggregateId: 'agg-1',
        aggregateType: 'Counter',
        aggregateVersion: 1,
      });
      await store.save(request);

      await store.markAsFailed(request.id, 'first', 2);
      expect(store.findByAggregateId('agg-1')).toMatchObject({
        status: 'PENDING',
        retryCount: 1,
        errorMessage: 'first',
      });

      await store.markAsFailed(request.id, 'second', 2);
      expect(store.findByAggregateId('agg-1')).toMatchObject({
        status: 'PENDING',
        retryCount: 2,
      });

      await store.markAsFailed(request.id, 'third', 2);
      expect(store.findByAggregateId('agg-1')).toMatchObject({
        status: 'DEAD',
        retryCount: 3,
        errorMessage: 'third',
      });
    });

    it('maxRetryCount の既定は 3', async () => {
      const store = createInMemorySnapshotRequestStore();
      const request = snapshotRequest({
        aggregateId: 'agg-1',
        aggregateType: 'Counter',
        aggregateVersion: 1,
      });
      await store.save(request);

      for (let i = 0; i < 3; i++) await store.markAsFailed(request.id, 'boom');
      expect(store.findByAggregateId('agg-1')?.status).toBe('PENDING');

      await store.markAsFailed(request.id, 'boom');
      expect(store.findByAggregateId('agg-1')?.status).toBe('DEAD');
    });
  });

  describe('deleteProcessed', () => {
    it('指定時刻より前に処理済みになったリクエストだけを削除する', async () => {
      const store = createInMemorySnapshotRequestStore();
      const processed = snapshotRequest({
        aggregateId: 'processed',
        aggregateType: 'Counter',
        aggregateVersion: 1,
      });
      const pending = snapshotRequest({
        aggregateId: 'pending',
        aggregateType: 'Counter',
        aggregateVersion: 1,
      });
      await store.save(processed);
      await store.save(pending);
      await store.markAsProcessed(processed.id);

      await store.deleteProcessed(new Date(Date.now() - 60_000));
      expect(store.size()).toBe(2);

      await store.deleteProcessed(new Date(Date.now() + 60_000));
      expect(store.getAll().map((request) => request.aggregateId)).toEqual(['pending']);
    });
  });
});
