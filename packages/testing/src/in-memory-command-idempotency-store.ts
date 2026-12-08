// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemoryCommandIdempotencyStore.kt
import type { CommandId, CommandIdempotencyStore } from '@ts-es/core';

/** インメモリの CommandIdempotencyStore(テスト用)。処理済みの commandId を集合で保持する */
export function createInMemoryCommandIdempotencyStore(): CommandIdempotencyStore & {
  /** 記録した commandId の件数 */
  size(): number;
} {
  const processed = new Set<CommandId>();
  return {
    isProcessed: async (commandId) => processed.has(commandId),
    // 集合への追加なので、二重に呼ばれても安全(冪等)
    markProcessed: async (commandId) => {
      processed.add(commandId);
    },
    size: () => processed.size,
  };
}
