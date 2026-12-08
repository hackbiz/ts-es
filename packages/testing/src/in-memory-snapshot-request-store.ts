// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemorySnapshotRequestStore.kt
import type { SnapshotRequest, SnapshotRequestStore } from '@ts-es/core';

/**
 * インメモリの SnapshotRequestStore(テスト用)
 *
 * (aggregateId, aggregateType) をキーにした UPSERT で重複排除する。
 */
export function createInMemorySnapshotRequestStore(): SnapshotRequestStore & {
  /** 保持しているリクエストの件数 */
  size(): number;
  /** 保持しているすべてのリクエスト */
  getAll(): readonly SnapshotRequest[];
  /** 集約IDでリクエストを探す */
  findByAggregateId(aggregateId: string): SnapshotRequest | undefined;
} {
  const requests = new Map<string, SnapshotRequest>();
  const keyOf = (request: SnapshotRequest) =>
    JSON.stringify([request.aggregateId, request.aggregateType]);

  /** id のリクエストを更新する。無ければ何もしない */
  const update = (id: string, change: (request: SnapshotRequest) => SnapshotRequest) => {
    const request = [...requests.values()].find((candidate) => candidate.id === id);
    if (request !== undefined) requests.set(keyOf(request), change(request));
  };

  return {
    save: async (request) => {
      const { processedAt: _processedAt, errorMessage: _errorMessage, ...rest } = request;
      requests.set(keyOf(request), { ...rest, status: 'PENDING', retryCount: 0 });
    },

    findPending: async (limit = 50) =>
      [...requests.values()]
        .filter((request) => request.status === 'PENDING')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit),

    markAsProcessed: async (id) => {
      update(id, (request) => ({ ...request, status: 'PROCESSED', processedAt: new Date() }));
    },

    markAsFailed: async (id, errorMessage, maxRetryCount = 3) => {
      update(id, (request) => {
        const retryCount = request.retryCount + 1;
        return {
          ...request,
          status: retryCount > maxRetryCount ? 'DEAD' : 'PENDING',
          retryCount,
          errorMessage,
        };
      });
    },

    deleteProcessed: async (olderThan) => {
      for (const [key, request] of requests) {
        if (
          request.status === 'PROCESSED' &&
          request.processedAt !== undefined &&
          request.processedAt.getTime() < olderThan.getTime()
        ) {
          requests.delete(key);
        }
      }
    },

    size: () => requests.size,
    getAll: () => [...requests.values()],
    findByAggregateId: (aggregateId) =>
      [...requests.values()].find((request) => request.aggregateId === aggregateId),
  };
}
