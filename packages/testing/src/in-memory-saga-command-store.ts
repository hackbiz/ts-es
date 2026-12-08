// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemorySagaCommandStore.kt
import type { PendingSagaCommand, SagaCommandStore } from '@ts-es/core';

/** インメモリの SagaCommandStore(テスト用) */
export function createInMemorySagaCommandStore(): SagaCommandStore & {
  /** 保持しているすべてのコマンド(保存順) */
  all(): readonly PendingSagaCommand[];
} {
  // Map は挿入順を保つため、保存順(移植元の seq 順)で取り出せる
  const commands = new Map<string, PendingSagaCommand>();
  const all = () => [...commands.values()];

  return {
    saveAll: async (saved) => {
      for (const command of saved) commands.set(command.id, command);
    },
    findPending: async (limit = 50) =>
      all()
        .filter((command) => command.status === 'PENDING')
        .slice(0, limit),
    markAsProcessed: async (id) => {
      const command = commands.get(id);
      if (command !== undefined) {
        commands.set(id, { ...command, status: 'PROCESSED', processedAt: new Date() });
      }
    },
    markAsFailed: async (id, errorMessage, maxRetryCount) => {
      const command = commands.get(id);
      if (command === undefined) throw new Error(`Saga コマンドが見つかりません: ${id}`);
      if (command.status !== 'PENDING') return command.status;
      const retryCount = command.retryCount + 1;
      const status = retryCount > maxRetryCount ? 'DEAD' : 'PENDING';
      commands.set(id, { ...command, status, retryCount, errorMessage });
      return status;
    },
    deleteProcessed: async (olderThan) => {
      for (const [id, command] of commands) {
        if (
          command.status === 'PROCESSED' &&
          command.processedAt !== undefined &&
          command.processedAt.getTime() < olderThan.getTime()
        ) {
          commands.delete(id);
        }
      }
    },
    all,
  };
}
