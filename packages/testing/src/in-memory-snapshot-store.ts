// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/InMemorySnapshotStore.kt
import type { AggregateSnapshot, SnapshotStore } from '@ts-es/core';

/** インメモリの SnapshotStore(テスト用)。スナップショットをシリアライズせずに保持する */
export function createInMemorySnapshotStore(): SnapshotStore & {
  /** 保持しているスナップショットの件数 */
  size(): number;
} {
  const snapshots = new Map<string, AggregateSnapshot<unknown>>();
  const keyOf = (aggregateId: string, aggregateType: string) =>
    JSON.stringify([aggregateId, aggregateType]);

  return {
    save: async (snapshot) => {
      snapshots.set(keyOf(snapshot.aggregateId, snapshot.aggregateType), snapshot);
    },
    load: async (aggregateId, aggregateType) => snapshots.get(keyOf(aggregateId, aggregateType)),
    loadVersion: async (aggregateId, aggregateType) =>
      snapshots.get(keyOf(aggregateId, aggregateType))?.version,
    delete: async (aggregateId, aggregateType) => {
      snapshots.delete(keyOf(aggregateId, aggregateType));
    },
    deleteOlderThan: async (olderThan) => {
      for (const [key, snapshot] of snapshots) {
        if (snapshot.createdAt.getTime() < olderThan.getTime()) snapshots.delete(key);
      }
    },
    size: () => snapshots.size,
  };
}
