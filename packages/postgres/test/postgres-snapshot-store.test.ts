// 移植元: framework-jdbc/src/test/kotlin/com/oghrk/es/store/impl/jdbc/ExposedSnapshotStoreTest.kt
// (移植元は SQLite。PostgreSQL のコンテナで検証する)
import { aggregateSnapshot, type SnapshotSerializer } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  type Counter,
  CounterId,
  counterSnapshotSerializer,
} from '../../testing/fixtures/counter.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresSnapshotStore } from '../src/index.ts';

describe.runIf(await dockerTestsEnabled())('PostgresSnapshotStore', () => {
  const postgres = usePostgres({ truncate: ['snapshots'] });
  const setup = (serializer: SnapshotSerializer = counterSnapshotSerializer) =>
    createPostgresSnapshotStore(createPostgresDatabase(postgres.pool), serializer);

  const counter = (version: number, value: number, id = CounterId.generate()): Counter => ({
    id,
    value,
    version,
  });

  const counterSnapshot = (
    state: Counter,
    options: { readonly aggregateType?: string; readonly createdAt?: Date } = {},
  ) =>
    aggregateSnapshot({
      aggregateId: state.id,
      aggregateType: options.aggregateType ?? 'Counter',
      version: state.version,
      state,
      ...(options.createdAt !== undefined && { createdAt: options.createdAt }),
    });

  describe('loadVersion', () => {
    it('version 列のみを取得し、集約状態のデシリアライズが発生しない', async () => {
      let deserializeCalls = 0;
      const counting: SnapshotSerializer = {
        ...counterSnapshotSerializer,
        deserialize: (payload, aggregateType) => {
          deserializeCalls++;
          return counterSnapshotSerializer.deserialize(payload, aggregateType);
        },
      };
      const store = setup(counting);
      const state = counter(7, 42);
      await store.save(counterSnapshot(state));

      expect(await store.loadVersion(state.id, 'Counter')).toBe(7);
      // 保存時の判定で使われるため、全体ロード(デシリアライズ)を避ける
      expect(deserializeCalls).toBe(0);

      expect(await store.loadVersion('missing', 'Counter')).toBeUndefined();
    });
  });

  describe('保存と取得', () => {
    it('スナップショットを DB に永続化して取得できる', async () => {
      const store = setup();
      const state = counter(10, 42);
      // TIMESTAMP はマイクロ秒精度なので、ミリ秒精度の Date はそのまま往復する
      const createdAt = new Date('2024-06-01T12:34:56.789Z');

      await store.save(counterSnapshot(state, { createdAt }));

      expect(await store.load(state.id, 'Counter')).toEqual({
        aggregateId: state.id,
        aggregateType: 'Counter',
        version: 10,
        state: { id: state.id, value: 42, version: 10 },
        createdAt,
      });
    });

    it('存在しないスナップショットは undefined を返す', async () => {
      expect(await setup().load('non-existent', 'Counter')).toBeUndefined();
    });

    it('シリアライザには集約タイプを渡す', async () => {
      const aggregateTypes: string[] = [];
      const recording: SnapshotSerializer = {
        serialize: (state, aggregateType) => {
          aggregateTypes.push(`serialize:${aggregateType}`);
          return counterSnapshotSerializer.serialize(state, aggregateType);
        },
        deserialize: (payload, aggregateType) => {
          aggregateTypes.push(`deserialize:${aggregateType}`);
          return counterSnapshotSerializer.deserialize(payload, aggregateType);
        },
      };
      const store = setup(recording);
      const state = counter(1, 1);

      await store.save(counterSnapshot(state, { aggregateType: 'AnotherType' }));
      await store.load(state.id, 'AnotherType');

      expect(aggregateTypes).toEqual(['serialize:AnotherType', 'deserialize:AnotherType']);
    });
  });

  describe('UPSERT', () => {
    it('同じキーで保存すると更新される', async () => {
      const store = setup();
      const id = CounterId.generate();

      await store.save(counterSnapshot(counter(5, 10, id)));
      await store.save(counterSnapshot(counter(15, 100, id)));

      expect(await store.load(id, 'Counter')).toMatchObject({
        version: 15,
        state: { value: 100 },
      });
      const { rows } = await postgres.pool.query('SELECT count(*) AS count FROM snapshots');
      expect(Number(rows[0].count)).toBe(1);
    });
  });

  describe('delete', () => {
    it('スナップショットを削除できる', async () => {
      const store = setup();
      const state = counter(5, 10);
      await store.save(counterSnapshot(state));

      await store.delete(state.id, 'Counter');

      expect(await store.load(state.id, 'Counter')).toBeUndefined();
    });

    it('集約タイプが異なるスナップショットは削除しない', async () => {
      const store = setup();
      const id = CounterId.generate();
      await store.save(counterSnapshot(counter(5, 10, id)));
      await store.save(counterSnapshot(counter(3, 5, id), { aggregateType: 'AnotherType' }));

      await store.delete(id, 'Counter');

      expect(await store.load(id, 'AnotherType')).toBeDefined();
    });
  });

  describe('deleteOlderThan', () => {
    it('指定時刻より古いスナップショットを削除する', async () => {
      const store = setup();
      const now = new Date();
      const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
      const oldState = counter(1, 1);
      const newState = counter(2, 2);
      await store.save(counterSnapshot(oldState, { createdAt: hoursAgo(2) }));
      await store.save(counterSnapshot(newState, { createdAt: now }));

      // 1時間前より古いものを削除
      await store.deleteOlderThan(hoursAgo(1));

      expect(await store.load(oldState.id, 'Counter')).toBeUndefined();
      expect(await store.load(newState.id, 'Counter')).toBeDefined();
    });
  });

  describe('複数集約タイプ', () => {
    it('異なる集約タイプのスナップショットを別々に管理できる', async () => {
      const store = setup();
      const id = CounterId.generate();

      await store.save(counterSnapshot(counter(5, 10, id)));
      await store.save(counterSnapshot(counter(3, 5, id), { aggregateType: 'AnotherType' }));

      expect((await store.load(id, 'Counter'))?.version).toBe(5);
      expect((await store.load(id, 'AnotherType'))?.version).toBe(3);
    });
  });

  describe('トランザクション', () => {
    it('進行中のトランザクションに参加し、ロールバックされれば保存されない', async () => {
      const database = createPostgresDatabase(postgres.pool);
      const store = createPostgresSnapshotStore(database, counterSnapshotSerializer);
      const state = counter(1, 1);

      await expect(
        database.transaction(async () => {
          await store.save(counterSnapshot(state));
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');

      expect(await store.load(state.id, 'Counter')).toBeUndefined();
    });
  });
});
