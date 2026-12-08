// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/InMemorySagaStore.kt
import type { SagaState, SagaStateEnvelope, SagaStore } from '@ts-es/core';

/** 終了したステータス。タイムアウトの対象外 */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['COMPLETED', 'FAILED', 'TIMED_OUT']);

/**
 * インメモリの SagaStore(テスト用)
 *
 * insert の重複拒否・update の楽観ロックなど、SagaStore の契約を再現する。
 */
export function createInMemorySagaStore(): SagaStore {
  const sagas = new Map<string, SagaStateEnvelope & { readonly sagaType: string }>();
  const keyOf = (sagaType: string, sagaId: string) => JSON.stringify([sagaType, sagaId]);
  const envelopesOf = (sagaType: string) =>
    [...sagas.values()]
      .filter((stored) => stored.sagaType === sagaType)
      .map(({ state, version }): SagaStateEnvelope => ({ state, version }));
  const update = async (sagaType: string, state: SagaState, expectedVersion: number) => {
    const key = keyOf(sagaType, state.sagaId);
    if (sagas.get(key)?.version !== expectedVersion) return false;
    sagas.set(key, { sagaType, state, version: expectedVersion + 1 });
    return true;
  };

  return {
    insert: async (sagaType, state) => {
      const key = keyOf(sagaType, state.sagaId);
      if (sagas.has(key)) return false;
      sagas.set(key, { sagaType, state, version: 1 });
      return true;
    },
    update,
    // インメモリでは update と saveAll の間に他の処理が割り込まないため、そのまま順に行う
    updateWithCommands: async (sagaType, state, expectedVersion, commands, commandStore) => {
      const updated = await update(sagaType, state, expectedVersion);
      if (updated && commands.length > 0) await commandStore.saveAll(commands);
      return updated;
    },
    load: async (sagaType, sagaId) => {
      const stored = sagas.get(keyOf(sagaType, sagaId));
      return stored && { state: stored.state, version: stored.version };
    },
    delete: async (sagaType, sagaId) => {
      sagas.delete(keyOf(sagaType, sagaId));
    },
    findByStatus: async (sagaType, status) =>
      envelopesOf(sagaType).filter(({ state }) => state.status === status),
    findTimedOut: async (sagaType) => {
      const now = Date.now();
      return envelopesOf(sagaType).filter(
        ({ state }) =>
          state.timeoutAt !== undefined &&
          state.timeoutAt.getTime() < now &&
          !TERMINAL_STATUSES.has(state.status),
      );
    },
    findByCorrelationId: async (sagaType, correlationId) =>
      envelopesOf(sagaType).find(({ state }) => state.correlationId === correlationId),
  };
}
