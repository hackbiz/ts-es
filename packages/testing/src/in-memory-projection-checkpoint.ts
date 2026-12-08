// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemoryProjectionCheckpoint.kt
import type { ProjectionCheckpoint } from '@ts-es/core';

/** インメモリの ProjectionCheckpoint(テスト用) */
export function createInMemoryProjectionCheckpoint(): ProjectionCheckpoint {
  const checkpoints = new Map<string, number>();
  return {
    getLastProcessedPosition: async (projectorId) => checkpoints.get(projectorId) ?? 0,
    saveCheckpoint: async (projectorId, position) => {
      checkpoints.set(projectorId, position);
    },
    deleteCheckpoint: async (projectorId) => {
      checkpoints.delete(projectorId);
    },
    getAllCheckpoints: async () => new Map(checkpoints),
  };
}
