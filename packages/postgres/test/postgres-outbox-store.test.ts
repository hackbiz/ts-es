// 移植元:
// - framework-jdbc/src/test/kotlin/com/oghrk/es/messaging/outbox/ExposedOutboxStoreTest.kt
// - framework-jdbc/src/test/kotlin/com/oghrk/es/messaging/outbox/OutboxClaimPostgresTest.kt
//
// 移植元の ExposedOutboxStoreTest は SQLite(FOR UPDATE なし)で動くが、TS 版は PostgreSQL のみのため
// 同じ契約を PostgreSQL で検証する
import { createOutboxRelay, type OutboxStatus, outboxEntry } from '@ts-es/core';
import { createRecordingEventPublisher, dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresOutboxStore } from '../src/index.ts';

const entry = (aggregateId: string, eventType: string) =>
  outboxEntry({
    aggregateId,
    aggregateType: 'Counter',
    eventType,
    payload: new TextEncoder().encode(`{"eventType":"${eventType}"}`),
    metadata: new Uint8Array([1, 2, 3]),
    topic: 'test-topic',
    partitionKey: aggregateId,
  });

const MINUTE = 60 * 1000;
const at = (minutes: number) => new Date(Date.UTC(2024, 0, 1, 0, 0) + minutes * MINUTE);

describe.runIf(await dockerTestsEnabled())('PostgresOutboxStore', () => {
  const postgres = usePostgres({ truncate: ['outbox'] });
  const setup = () => createPostgresOutboxStore(createPostgresDatabase(postgres.pool));

  describe('save / findById', () => {
    it('保存したエントリを読み戻せる', async () => {
      const store = setup();
      const saved = outboxEntry({
        ...entry('agg-1', 'CounterCreated'),
        createdAt: new Date('2024-01-01T09:00:00.123Z'),
      });

      await store.save(saved);

      const found = await store.findById(saved.id);
      expect(found).toEqual({ ...saved, seq: expect.any(Number) });
      expect(found?.seq).toBeGreaterThan(0);
      expect(found?.payload).toBeInstanceOf(Uint8Array);
    });

    it('無ければ undefined を返す', async () => {
      expect(await setup().findById('missing')).toBeUndefined();
    });
  });

  describe('seq 採番', () => {
    it('挿入順に単調増加する seq が DB で採番され、findPending は seq 順で返す', async () => {
      const store = setup();
      await store.saveAll([entry('a', 'E1'), entry('a', 'E2')]);
      await store.save(entry('b', 'E3'));

      const pending = await store.findPending();

      expect(pending.map((found) => found.eventType)).toEqual(['E1', 'E2', 'E3']);
      const seqs = pending.map((found) => found.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(new Set(seqs).size).toBe(3);
    });

    it('findPending / findByStatus は limit 件まで返す', async () => {
      const store = setup();
      await store.saveAll([entry('a', 'E1'), entry('a', 'E2'), entry('a', 'E3')]);

      expect(await store.findPending(2)).toHaveLength(2);
      expect(await store.findByStatus('PENDING', 1)).toHaveLength(1);
    });
  });

  describe('markAsProcessed / deleteProcessed', () => {
    it('処理済みにすると findPending の対象外になり、保持期間を過ぎたら削除できる', async () => {
      const store = setup();
      const processed = entry('a', 'E1');
      await store.saveAll([processed, entry('b', 'E2')]);

      await store.markAsProcessed(processed.id);
      expect((await store.findPending()).map((found) => found.eventType)).toEqual(['E2']);
      expect(await store.findById(processed.id)).toMatchObject({
        status: 'PROCESSED',
        processedAt: expect.any(Date),
      });

      await store.deleteProcessed(new Date(Date.now() - MINUTE));
      expect(await store.findById(processed.id)).toBeDefined();
      await store.deleteProcessed(new Date(Date.now() + MINUTE));
      expect(await store.findById(processed.id)).toBeUndefined();
      expect(await store.findPending()).toHaveLength(1);
    });
  });

  describe('markAsFailed', () => {
    it('リトライ可能な失敗では PENDING のまま retryCount と nextRetryAt を更新し、クレームを解放する', async () => {
      const store = setup();
      const saved = entry('a', 'E1');
      await store.save(saved);
      await store.claimPending('instance-A', 10, at(5), at(0));
      const retryAt = new Date('2024-01-01T09:05:00.123Z');

      expect(await store.markAsFailed(saved.id, 'boom', retryAt, 3)).toBe('PENDING');

      const stored = await store.findById(saved.id);
      expect(stored).toMatchObject({ retryCount: 1, nextRetryAt: retryAt, errorMessage: 'boom' });
      expect(stored?.claimedBy).toBeUndefined();
      expect(stored?.claimedUntil).toBeUndefined();
      // PENDING のままなので findPending の対象(恒久停止しない)
      expect((await store.findPending()).map((found) => found.id)).toEqual([saved.id]);
    });

    it('maxRetryCount 超過で DEAD に遷移し、findPending の対象から外れる', async () => {
      const store = setup();
      const saved = entry('a', 'E1');
      await store.save(saved);

      expect(await store.markAsFailed(saved.id, 'boom1', at(0), 1)).toBe('PENDING');
      expect(await store.markAsFailed(saved.id, 'boom2', at(0), 1)).toBe('DEAD');

      const stored = await store.findById(saved.id);
      expect(stored).toMatchObject({ status: 'DEAD', retryCount: 2, errorMessage: 'boom2' });
      expect(stored?.nextRetryAt).toBeUndefined();
      expect(await store.findPending()).toEqual([]);
      expect((await store.findByStatus('DEAD')).map((found) => found.id)).toEqual([saved.id]);
    });

    it('PENDING 以外のエントリは変更せず、現在のステータスを返す', async () => {
      const store = setup();
      const saved = entry('a', 'E1');
      await store.save(saved);
      await store.markAsProcessed(saved.id);

      expect(await store.markAsFailed(saved.id, 'late', at(0), 1)).toBe('PROCESSED');
      expect(await store.findById(saved.id)).toMatchObject({ retryCount: 0 });
    });

    it('存在しない ID は例外を投げる', async () => {
      await expect(setup().markAsFailed('missing', 'boom', at(0), 1)).rejects.toThrow('missing');
    });

    it('並行 markAsFailed でも retryCount が正確に数えられる(単一 UPDATE の式)', async () => {
      const store = setup();
      const saved = entry('a', 'E1');
      await store.save(saved);

      await Promise.all(
        Array.from({ length: 10 }, () => store.markAsFailed(saved.id, 'boom', at(0), 100)),
      );

      expect((await store.findById(saved.id))?.retryCount).toBe(10);
    });
  });

  describe('claimPending', () => {
    it('単一インスタンスで全 PENDING エントリを seq 順にクレームできる', async () => {
      const store = setup();
      await store.saveAll([entry('a', 'E1'), entry('a', 'E2'), entry('b', 'E3')]);

      const claimed = await store.claimPending('instance-A', 10, at(5), at(0));

      expect(claimed.map((found) => found.eventType)).toEqual(['E1', 'E2', 'E3']);
      expect(claimed.every((found) => found.claimedBy === 'instance-A')).toBe(true);
      expect(claimed.map((found) => found.claimedUntil)).toEqual([at(5), at(5), at(5)]);
    });

    it('並行クレームでエントリが重複せず、同一集約は単一インスタンスに割り当てられる', async () => {
      const store = setup();
      // 10集約 × 3イベント
      for (let aggregate = 1; aggregate <= 10; aggregate++) {
        await store.saveAll([1, 2, 3].map((n) => entry(`agg-${aggregate}`, `Event${n}`)));
      }
      const now = new Date();
      const lease = new Date(now.getTime() + MINUTE);

      const [claimedA, claimedB] = await Promise.all([
        store.claimPending('instance-A', 15, lease, now),
        store.claimPending('instance-B', 15, lease, now),
      ]);

      // エントリの重複なし
      const idsA = new Set(claimedA.map((found) => found.id));
      expect(claimedB.filter((found) => idsA.has(found.id))).toEqual([]);
      // 同一集約が両インスタンスに分かれていない
      const aggregatesA = new Set(claimedA.map((found) => found.aggregateId));
      expect(claimedB.filter((found) => aggregatesA.has(found.aggregateId))).toEqual([]);
    });

    it('有効な lease 中のエントリは他インスタンスがクレームできず、失効後に回収できる', async () => {
      const store = setup();
      await store.saveAll([entry('agg-1', 'Event1'), entry('agg-1', 'Event2')]);

      expect(await store.claimPending('instance-A', 10, at(1), at(0))).toHaveLength(2);
      // lease 有効中: B はクレームできない(クラッシュしていない A の処理中を尊重する)
      expect(await store.claimPending('instance-B', 10, at(1), at(0))).toEqual([]);
      // lease 失効後(now を未来に進めて模擬): B が回収できる = at-least-once
      expect(await store.claimPending('instance-B', 10, at(3), at(2))).toHaveLength(2);
    });

    it('同一集約に他インスタンスの有効なクレームがあれば、その集約は丸ごと除外する', async () => {
      const store = setup();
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
      const store = setup();
      await store.save(entry('agg-1', 'Event1'));

      expect(await store.claimPending('instance-A', 10, at(1), at(0))).toHaveLength(1);
      // 同一インスタンスは lease 中でも再取得できる(ポーリングの継続)
      const extended = await store.claimPending('instance-A', 10, at(2), at(0));
      expect(extended.map((found) => found.claimedUntil)).toEqual([at(2)]);
    });

    it('並行するクレームでも、1 つの集約のエントリが複数のインスタンスに分かれない', async () => {
      // SKIP LOCKED だけでは、並行するクレームが同じ集約の先頭と後続を別々にロックできてしまう
      // (どちらのトランザクションも、相手のクレームがコミットされる前に除外の条件を評価するため)
      const store = setup();
      for (let round = 0; round < 5; round++) {
        await postgres.pool.query('TRUNCATE outbox');
        for (let aggregate = 1; aggregate <= 100; aggregate++) {
          await store.saveAll([1, 2, 3].map((n) => entry(`agg-${aggregate}`, `Event${n}`)));
        }

        const claims = await Promise.all(
          ['A', 'B', 'C', 'D'].map((instance) =>
            store.claimPending(`instance-${instance}`, 1000, at(1), at(0)),
          ),
        );

        const owners = Map.groupBy(
          claims.flatMap((claimed, index) => claimed.map((found) => ({ found, index }))),
          ({ found }) => found.aggregateId,
        );
        const split = [...owners].filter(
          ([, claimed]) => new Set(claimed.map(({ index }) => index)).size > 1,
        );
        expect(split.map(([aggregateId]) => aggregateId)).toEqual([]);
        expect(claims.flat()).toHaveLength(300);
      }
    });
  });

  describe('Relay の 2 インスタンス並行', () => {
    it('全エントリが欠落なく配信され、lease 有効中の重複配信がない', async () => {
      const store = setup();
      for (let aggregate = 1; aggregate <= 20; aggregate++) {
        await store.saveAll([1, 2].map((n) => entry(`agg-${aggregate}`, `Event${n}`)));
      }
      const publisher = createRecordingEventPublisher();
      const relay = (instanceId: string) =>
        createOutboxRelay({
          outboxStore: store,
          eventPublisher: publisher,
          config: { retryBackoff: 0, instanceId },
        });
      const run = async (instanceId: string) => {
        const target = relay(instanceId);
        let total = 0;
        for (let i = 0; i < 20; i++) total += await target.processOnce();
        return total;
      };

      const counts = await Promise.all([run('relay-A'), run('relay-B')]);

      // 合計は全 40 エントリと一致する(重複・欠落なし)
      expect(counts[0] + counts[1]).toBe(40);
      expect(publisher.published).toHaveLength(40);
      expect(await store.findPending()).toEqual([]);
      expect(await store.findByStatus('PROCESSED' satisfies OutboxStatus, 100)).toHaveLength(40);
      // 同一集約内の配信順序が保たれている
      for (let aggregate = 1; aggregate <= 20; aggregate++) {
        const types = publisher.published
          .filter((message) => message.key === `agg-${aggregate}`)
          .map((message) => message.headers?.eventType);
        expect(types).toEqual(['Event1', 'Event2']);
      }
    });
  });
});
