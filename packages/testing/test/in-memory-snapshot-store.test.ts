// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/SnapshotStoreTest.kt
import { aggregateSnapshot } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { type Counter, CounterId } from '../fixtures/counter.ts';
import { createInMemorySnapshotStore } from '../src/index.ts';

const counterSnapshot = (
  counter: Counter,
  options: { readonly aggregateType?: string; readonly createdAt?: Date } = {},
) =>
  aggregateSnapshot({
    aggregateId: counter.id,
    aggregateType: options.aggregateType ?? 'Counter',
    version: counter.version,
    state: counter,
    ...(options.createdAt !== undefined && { createdAt: options.createdAt }),
  });

const counter = (version: number, value: number, id = CounterId.generate()): Counter => ({
  id,
  value,
  version,
});

describe('createInMemorySnapshotStore', () => {
  describe('save / load', () => {
    it('スナップショットを保存して読み込める', async () => {
      const store = createInMemorySnapshotStore();
      const state = counter(10, 42);
      const snapshot = counterSnapshot(state);

      await store.save(snapshot);

      expect(await store.load(state.id, 'Counter')).toEqual({
        aggregateId: state.id,
        aggregateType: 'Counter',
        version: 10,
        state: { id: state.id, value: 42, version: 10 },
        createdAt: snapshot.createdAt,
      });
    });
  });

  describe('存在しないスナップショットの読み込み', () => {
    it('存在しない場合は undefined を返す', async () => {
      const store = createInMemorySnapshotStore();

      expect(await store.load('non-existent-id', 'Counter')).toBeUndefined();
    });

    it('aggregateId が一致しても aggregateType が異なれば undefined を返す', async () => {
      const store = createInMemorySnapshotStore();
      const state = counter(5, 10);
      await store.save(counterSnapshot(state));

      expect(await store.load(state.id, 'DifferentType')).toBeUndefined();
    });
  });

  describe('上書き', () => {
    it('同じキーで保存すると上書きされる', async () => {
      const store = createInMemorySnapshotStore();
      const id = CounterId.generate();

      await store.save(counterSnapshot(counter(5, 10, id)));
      await store.save(counterSnapshot(counter(10, 20, id)));

      expect(await store.load(id, 'Counter')).toMatchObject({
        version: 10,
        state: { value: 20 },
      });
      expect(store.size()).toBe(1);
    });
  });

  describe('loadVersion', () => {
    it('スナップショットのバージョンを返し、存在しなければ undefined を返す', async () => {
      const store = createInMemorySnapshotStore();
      const state = counter(7, 42);
      await store.save(counterSnapshot(state));

      expect(await store.loadVersion(state.id, 'Counter')).toBe(7);
      expect(await store.loadVersion('missing', 'Counter')).toBeUndefined();
    });
  });

  describe('delete', () => {
    it('スナップショットを削除できる', async () => {
      const store = createInMemorySnapshotStore();
      const state = counter(5, 10);
      await store.save(counterSnapshot(state));

      await store.delete(state.id, 'Counter');

      expect(await store.load(state.id, 'Counter')).toBeUndefined();
    });

    it('存在しないスナップショットの削除は何もしない', async () => {
      const store = createInMemorySnapshotStore();

      await expect(store.delete('non-existent-id', 'Counter')).resolves.toBeUndefined();
    });
  });

  describe('deleteOlderThan', () => {
    const now = new Date('2024-06-01T12:00:00Z');
    const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

    it('指定した時刻より古いスナップショットを削除する', async () => {
      const store = createInMemorySnapshotStore();
      const oldState = counter(1, 1);
      const newState = counter(2, 2);
      await store.save(counterSnapshot(oldState, { createdAt: minutesAgo(60) }));
      await store.save(counterSnapshot(newState, { createdAt: now }));

      // 30分前より古いものを削除
      await store.deleteOlderThan(minutesAgo(30));

      expect(store.size()).toBe(1);
      expect(await store.load(oldState.id, 'Counter')).toBeUndefined();
      expect(await store.load(newState.id, 'Counter')).toBeDefined();
    });

    it('条件に一致するものがなければ何も削除しない', async () => {
      const store = createInMemorySnapshotStore();
      await store.save(counterSnapshot(counter(1, 1), { createdAt: now }));

      await store.deleteOlderThan(minutesAgo(60));

      expect(store.size()).toBe(1);
    });
  });

  describe('複数集約タイプ', () => {
    it('異なる集約タイプのスナップショットを別々に管理できる', async () => {
      const store = createInMemorySnapshotStore();
      const id = CounterId.generate();

      await store.save(counterSnapshot(counter(5, 10, id)));
      await store.save(counterSnapshot(counter(3, 5, id), { aggregateType: 'AnotherType' }));

      expect(store.size()).toBe(2);
      expect((await store.load(id, 'Counter'))?.version).toBe(5);
      expect((await store.load(id, 'AnotherType'))?.version).toBe(3);
    });
  });
});
