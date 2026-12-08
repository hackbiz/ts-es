// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemoryOutboxStore.kt
// (移植元には単体テストが無いため、PostgreSQL 実装のテスト(ExposedOutboxStoreTest /
// OutboxClaimPostgresTest)と同じ契約をインメモリ実装で検証する)
import { outboxEntry } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryOutboxStore } from '../src/index.ts';

const entry = (aggregateId: string, eventType: string) =>
  outboxEntry({
    aggregateId,
    aggregateType: 'Counter',
    eventType,
    payload: new Uint8Array(),
    metadata: new Uint8Array(),
    topic: 'test-topic',
    partitionKey: aggregateId,
  });

const at = (minutes: number) => new Date(Date.UTC(2024, 0, 1, 0, minutes));

describe('createInMemoryOutboxStore', () => {
  describe('seq 採番', () => {
    it('挿入順に単調増加する seq を採番し、findPending は seq 順で返す', async () => {
      const store = createInMemoryOutboxStore();
      await store.saveAll([entry('a', 'E1'), entry('a', 'E2')]);
      await store.save(entry('b', 'E3'));

      const pending = await store.findPending();

      expect(pending.map((found) => found.eventType)).toEqual(['E1', 'E2', 'E3']);
      expect(pending.map((found) => found.seq)).toEqual([1, 2, 3]);
    });

    it('findPending は limit 件まで返す', async () => {
      const store = createInMemoryOutboxStore();
      await store.saveAll([entry('a', 'E1'), entry('a', 'E2'), entry('a', 'E3')]);

      expect(await store.findPending(2)).toHaveLength(2);
    });
  });

  describe('claimPending', () => {
    it('単一インスタンスで全 PENDING エントリを seq 順にクレームできる', async () => {
      const store = createInMemoryOutboxStore();
      await store.saveAll([entry('a', 'E1'), entry('a', 'E2'), entry('b', 'E3')]);

      const claimed = await store.claimPending('instance-A', 10, at(5), at(0));

      expect(claimed.map((found) => found.eventType)).toEqual(['E1', 'E2', 'E3']);
      expect(claimed.every((found) => found.claimedBy === 'instance-A')).toBe(true);
      expect(claimed.every((found) => found.claimedUntil?.getTime() === at(5).getTime())).toBe(
        true,
      );
    });

    it('有効な lease 中のエントリは他インスタンスがクレームできず、失効後に回収できる', async () => {
      const store = createInMemoryOutboxStore();
      await store.saveAll([entry('agg-1', 'Event1'), entry('agg-1', 'Event2')]);

      expect(await store.claimPending('instance-A', 10, at(1), at(0))).toHaveLength(2);
      expect(await store.claimPending('instance-B', 10, at(1), at(0))).toEqual([]);
      expect(await store.claimPending('instance-B', 10, at(3), at(2))).toHaveLength(2);
    });

    it('同一集約に他インスタンスの有効なクレームがあれば、その集約は丸ごと除外する', async () => {
      const store = createInMemoryOutboxStore();
      await store.saveAll([
        entry('agg-1', 'Event1'),
        entry('agg-1', 'Event2'),
        entry('agg-2', 'X'),
      ]);

      // A は agg-1 の先頭だけをクレームする
      expect(await store.claimPending('instance-A', 1, at(1), at(0))).toHaveLength(1);

      const claimedB = await store.claimPending('instance-B', 10, at(1), at(0));
      expect(claimedB.map((found) => found.aggregateId)).toEqual(['agg-2']);
    });

    it('自インスタンスの既存クレームは再クレームできる(lease 延長)', async () => {
      const store = createInMemoryOutboxStore();
      await store.save(entry('agg-1', 'Event1'));

      expect(await store.claimPending('instance-A', 10, at(1), at(0))).toHaveLength(1);
      const extended = await store.claimPending('instance-A', 10, at(2), at(0));
      expect(extended.map((found) => found.claimedUntil)).toEqual([at(2)]);
    });
  });

  describe('markAsFailed', () => {
    it('リトライ可能な失敗では PENDING のまま retryCount と nextRetryAt を更新し、クレームを解放する', async () => {
      const store = createInMemoryOutboxStore();
      const saved = entry('a', 'E1');
      await store.save(saved);
      await store.claimPending('instance-A', 10, at(1), at(0));

      expect(await store.markAsFailed(saved.id, 'boom', at(5), 3)).toBe('PENDING');

      const stored = await store.findById(saved.id);
      expect(stored).toMatchObject({ retryCount: 1, nextRetryAt: at(5), errorMessage: 'boom' });
      expect(stored?.claimedBy).toBeUndefined();
      expect(stored?.claimedUntil).toBeUndefined();
      expect((await store.findPending()).map((found) => found.id)).toEqual([saved.id]);
    });

    it('maxRetryCount 超過で DEAD に遷移し findPending の対象から外れる', async () => {
      const store = createInMemoryOutboxStore();
      const saved = entry('a', 'E1');
      await store.save(saved);

      expect(await store.markAsFailed(saved.id, 'boom1', at(0), 1)).toBe('PENDING');
      expect(await store.markAsFailed(saved.id, 'boom2', at(0), 1)).toBe('DEAD');

      expect(await store.findById(saved.id)).toMatchObject({ status: 'DEAD', retryCount: 2 });
      expect((await store.findById(saved.id))?.nextRetryAt).toBeUndefined();
      expect(await store.findPending()).toEqual([]);
      expect((await store.findByStatus('DEAD')).map((found) => found.id)).toEqual([saved.id]);
    });

    it('PENDING 以外のエントリは変更せず、現在のステータスを返す', async () => {
      const store = createInMemoryOutboxStore();
      const saved = entry('a', 'E1');
      await store.save(saved);
      await store.markAsProcessed(saved.id);

      expect(await store.markAsFailed(saved.id, 'late', at(0), 1)).toBe('PROCESSED');
      expect(await store.findById(saved.id)).toMatchObject({ retryCount: 0 });
    });

    it('存在しない ID は例外を投げる', async () => {
      const store = createInMemoryOutboxStore();

      await expect(store.markAsFailed('missing', 'boom', at(0), 1)).rejects.toThrow('missing');
    });
  });

  describe('deleteProcessed', () => {
    it('指定時刻より前に処理済みになったエントリだけを削除する', async () => {
      const store = createInMemoryOutboxStore();
      const processed = entry('a', 'E1');
      await store.saveAll([processed, entry('b', 'E2')]);
      await store.markAsProcessed(processed.id);

      await store.deleteProcessed(new Date(Date.now() - 60_000));
      expect(store.all()).toHaveLength(2);

      await store.deleteProcessed(new Date(Date.now() + 60_000));
      expect(store.all().map((found) => found.eventType)).toEqual(['E2']);
    });
  });

  it('findById は無ければ undefined を返す', async () => {
    expect(await createInMemoryOutboxStore().findById('missing')).toBeUndefined();
  });
});
