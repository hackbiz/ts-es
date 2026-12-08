// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemoryOutboxStore.kt
import type { OutboxEntry, OutboxStore } from '@ts-es/core';

/**
 * インメモリの OutboxStore(テスト用)
 *
 * seq の採番・lease 方式のクレーム・リトライと DEAD への遷移など、OutboxStore の契約を再現する。
 */
export function createInMemoryOutboxStore(): OutboxStore & {
  /** 保持しているすべてのエントリ(seq 順) */
  all(): readonly OutboxEntry[];
} {
  const entries = new Map<string, OutboxEntry>();
  let seq = 0;

  const bySeq = () => [...entries.values()].sort((a, b) => a.seq - b.seq);
  const pending = () => bySeq().filter((entry) => entry.status === 'PENDING');
  const save = async (entry: OutboxEntry) => {
    seq++;
    entries.set(entry.id, { ...entry, seq });
  };

  return {
    save,
    saveAll: async (saved) => {
      for (const entry of saved) await save(entry);
    },

    findPending: async (limit = 100) => pending().slice(0, limit),

    claimPending: async (instanceId, limit, leaseUntil, now) => {
      const leased = (entry: OutboxEntry) =>
        entry.claimedUntil !== undefined && entry.claimedUntil.getTime() > now.getTime();
      // 他インスタンスの有効なクレームがある集約は丸ごと除外する
      const foreignClaimedAggregates = new Set(
        pending()
          .filter((entry) => leased(entry) && entry.claimedBy !== instanceId)
          .map((entry) => entry.aggregateId),
      );
      const claimed = pending()
        .filter(
          (entry) =>
            !foreignClaimedAggregates.has(entry.aggregateId) &&
            (!leased(entry) || entry.claimedBy === instanceId),
        )
        .slice(0, limit)
        .map((entry) => ({ ...entry, claimedBy: instanceId, claimedUntil: leaseUntil }));
      for (const entry of claimed) entries.set(entry.id, entry);
      return claimed;
    },

    findByStatus: async (status, limit = 100) =>
      bySeq()
        .filter((entry) => entry.status === status)
        .slice(0, limit),

    markAsProcessed: async (id) => {
      const entry = entries.get(id);
      if (entry !== undefined) {
        entries.set(id, { ...entry, status: 'PROCESSED', processedAt: new Date() });
      }
    },

    markAsFailed: async (id, errorMessage, nextRetryAt, maxRetryCount) => {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`Outbox エントリが見つかりません: ${id}`);
      if (entry.status !== 'PENDING') return entry.status;
      // クレームも解放し、バックオフ後はどのインスタンスでもリトライできるようにする
      const { claimedBy: _claimedBy, claimedUntil: _claimedUntil, ...released } = entry;
      const retryCount = entry.retryCount + 1;
      if (retryCount > maxRetryCount) {
        const { nextRetryAt: _nextRetryAt, ...dead } = released;
        entries.set(id, { ...dead, status: 'DEAD', retryCount, errorMessage });
        return 'DEAD';
      }
      entries.set(id, { ...released, retryCount, errorMessage, nextRetryAt });
      return 'PENDING';
    },

    deleteProcessed: async (olderThan) => {
      for (const [id, entry] of entries) {
        if (
          entry.status === 'PROCESSED' &&
          entry.processedAt !== undefined &&
          entry.processedAt.getTime() < olderThan.getTime()
        ) {
          entries.delete(id);
        }
      }
    },

    findById: async (id) => entries.get(id),

    all: bySeq,
  };
}
