// 移植元:
// - framework-jdbc/src/test/kotlin/com/oghrk/es/store/impl/jdbc/ExposedEventStoreTest.kt
//   (TransactionalEventDispatcher の原子性は transactional-event-dispatcher.test.ts で検証する)
// - framework-jdbc/src/test/kotlin/com/oghrk/es/store/impl/jdbc/ExposedEventStorePostgresTest.kt
// 検索系は @ts-es/testing の InMemoryEventStore と同じ EventStore の契約として検証する
import { randomUUID } from 'node:crypto';
import { type EventEnvelope, type EventStore, either, eventEnvelope } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  type CounterEvent,
  CounterId,
  counterEventSerializer,
} from '../../testing/fixtures/counter.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresEventStore } from '../src/index.ts';

const created = (
  id: string,
  initialValue: number,
  occurredAt?: Date,
): EventEnvelope<CounterEvent> =>
  eventEnvelope({
    payload: { type: 'CounterCreated', counterId: CounterId.unsafeFrom(id), initialValue },
    aggregateId: id,
    aggregateType: 'Counter',
    ...(occurredAt !== undefined && { occurredAt }),
  });

const append = (
  store: EventStore,
  aggregateId: string,
  envelopes: readonly EventEnvelope[],
  expectedVersion: number,
  aggregateType = 'Counter',
) => either((raise) => store.append(raise, aggregateId, aggregateType, envelopes, expectedVersion));

const appendOk = async (...args: Parameters<typeof append>) => {
  const result = await append(...args);
  if (!result.ok) expect.fail(`保存に失敗しました: ${JSON.stringify(result.error)}`);
  return result.value;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(await dockerTestsEnabled())('PostgresEventStore', () => {
  const postgres = usePostgres({ truncate: ['events', 'event_global_sequence'] });
  const setup = () => {
    const database = createPostgresDatabase(postgres.pool);
    return { database, store: createPostgresEventStore(database, counterEventSerializer) };
  };
  const rowCount = async () =>
    Number((await postgres.pool.query('SELECT count(*) AS count FROM events')).rows[0].count);

  describe('append + 楽観ロック', () => {
    it('イベントを保存して読み戻せる', async () => {
      const { store } = setup();
      const id = CounterId.generate();
      const first = created(id, 10, new Date('2024-01-01T09:00:00.123Z'));
      const second = created(id, 20);

      const result = await appendOk(store, id, [first, second], 0);

      expect(result.newVersion).toBe(2);
      expect(result.globalPosition).toBe(2);
      const expected = {
        eventId: first.eventId,
        aggregateId: id,
        aggregateType: 'Counter',
        eventType: 'CounterCreated',
        payload: counterEventSerializer.serialize(first.payload),
        metadata: counterEventSerializer.serializeMetadata(first.metadata),
        occurredAt: first.occurredAt,
        globalPosition: 1,
        aggregateVersion: 1,
        schemaVersion: 1,
      };
      expect(result.storedEvents).toEqual([
        expected,
        expect.objectContaining({
          eventId: second.eventId,
          globalPosition: 2,
          aggregateVersion: 2,
        }),
      ]);
      expect(await store.findByAggregateId(id)).toEqual(result.storedEvents);
      expect(await rowCount()).toBe(2);
    });

    it('楽観ロック衝突時は OptimisticLockError を raise し、行は増えない(ロールバック)', async () => {
      const { store } = setup();
      const id = CounterId.generate();
      await appendOk(store, id, [created(id, 1)], 0);

      // 既に version 1 なのに expectedVersion=0 を渡す → 衝突
      const conflict = await append(store, id, [created(id, 2)], 0);

      expect(conflict).toEqual({
        ok: false,
        error: {
          type: 'OptimisticLockError',
          aggregateId: id,
          expectedVersion: 0,
          actualVersion: 1,
        },
      });
      expect(await rowCount()).toBe(1);
    });

    it('空のイベント列は何も保存せず、期待バージョンとポジション 0 を返す', async () => {
      const { store } = setup();
      const id = CounterId.generate();

      const result = await appendOk(store, id, [], 3);

      expect(result).toEqual({ newVersion: 3, globalPosition: 0, storedEvents: [] });
      expect(await rowCount()).toBe(0);
    });

    it('イベントの type を永続化識別子(eventType)として保存する', async () => {
      const { store } = setup();
      const id = CounterId.generate();

      await appendOk(store, id, [created(id, 1)], 0);

      const [stored] = await store.findByAggregateId(id);
      expect(stored?.eventType).toBe('CounterCreated');
      expect(
        counterEventSerializer.deserialize(
          stored?.payload ?? new Uint8Array(),
          'CounterCreated',
          1,
        ),
      ).toEqual({ type: 'CounterCreated', counterId: id, initialValue: 1 });
    });

    it('occurredAt はセッションのタイムゾーンに関係なく UTC の時刻で保存し、同じ時刻で読み戻す', async () => {
      const { database, store } = setup();
      const id = CounterId.generate();
      const occurredAt = new Date('2024-01-01T09:00:00.123Z');

      const [stored, column] = await database.transaction(async (tx) => {
        await tx.query("SET LOCAL TIME ZONE 'Asia/Tokyo'");
        await appendOk(store, id, [created(id, 1, occurredAt)], 0);
        const [event] = await store.findByAggregateIdUntil(id, occurredAt);
        const [row] = await tx.query<{ occurred_at: string }>(
          `SELECT to_char(occurred_at, 'YYYY-MM-DD HH24:MI:SS.MS') AS occurred_at FROM events`,
        );
        return [event, row?.occurred_at];
      });

      expect(stored?.occurredAt).toEqual(occurredAt);
      expect(column).toBe('2024-01-01 09:00:00.123');
    });
  });

  describe('getLatestGlobalPosition', () => {
    it('イベントが無い場合は 0 を返す', async () => {
      const { store } = setup();

      expect(await store.getLatestGlobalPosition()).toBe(0);
    });

    it('最新の globalPosition を返す', async () => {
      const { store } = setup();
      const id1 = CounterId.generate();
      const id2 = CounterId.generate();
      await appendOk(store, id1, [created(id1, 1)], 0);
      await appendOk(store, id2, [created(id2, 2)], 0);

      expect(await store.getLatestGlobalPosition()).toBe(2);
    });
  });

  describe('検索', () => {
    const seed = async () => {
      const { store } = setup();
      const a = CounterId.generate();
      const b = CounterId.generate();
      await appendOk(store, a, [created(a, 1, new Date('2024-01-01T00:00:00Z'))], 0);
      await appendOk(store, b, [created(b, 2)], 0, 'Other');
      await appendOk(store, a, [created(a, 3, new Date('2024-02-01T00:00:00Z'))], 1);
      await appendOk(store, a, [created(a, 4, new Date('2024-03-01T00:00:00Z'))], 2);
      return { store, a };
    };
    const values = (
      events: readonly { readonly payload: Uint8Array; readonly eventType: string }[],
    ) =>
      events.map((event) => {
        const decoded = counterEventSerializer.deserialize(event.payload, event.eventType, 1);
        return decoded.type === 'CounterCreated' ? decoded.initialValue : undefined;
      });

    it('getAggregateVersion は保存がなければ 0', async () => {
      const { store, a } = await seed();

      expect(await store.getAggregateVersion(a)).toBe(3);
      expect(await store.getAggregateVersion('missing')).toBe(0);
    });

    it('findByAggregateId は fromVersion より後のイベントをバージョン順に返す', async () => {
      const { store, a } = await seed();

      expect(values(await store.findByAggregateId(a))).toEqual([1, 3, 4]);
      expect(values(await store.findByAggregateId(a, 1))).toEqual([3, 4]);
      expect(await store.findByAggregateId('missing')).toEqual([]);
    });

    it('findAll はグローバル順に fromPosition より後のイベントを limit 件まで返す', async () => {
      const { store } = await seed();

      expect(values(await store.findAll())).toEqual([1, 2, 3, 4]);
      expect(values(await store.findAll(1, 2))).toEqual([2, 3]);
    });

    it('findByAggregateType は指定した集約タイプのイベントだけを返す', async () => {
      const { store } = await seed();

      expect(values(await store.findByAggregateType('Counter'))).toEqual([1, 3, 4]);
      expect(values(await store.findByAggregateType('Counter', 2, 1))).toEqual([3]);
    });

    it('findByAggregateIdUntil は指定時刻以前に発生したイベントを返す', async () => {
      const { store, a } = await seed();

      expect(
        values(await store.findByAggregateIdUntil(a, new Date('2024-02-01T00:00:00Z'))),
      ).toEqual([1, 3]);
    });

    it('findByAggregateIdUntilVersion は指定バージョン以下のイベントを返す', async () => {
      const { store, a } = await seed();

      expect(values(await store.findByAggregateIdUntilVersion(a, 2))).toEqual([1, 3]);
    });
  });

  describe('並行 append', () => {
    it('同一集約への 50 並行 append は 1 件だけ成功し、敗者は全員 OptimisticLockError を受け取る', async () => {
      const { store } = setup();
      const id = CounterId.generate();

      const results = await Promise.all(
        Array.from({ length: 50 }, (_, n) => append(store, id, [created(id, n)], 0)),
      );

      // 生の DB 例外が漏れず、全件が Result に収まっている
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      for (const result of results.filter((result) => !result.ok)) {
        expect(result).toEqual({
          ok: false,
          error: expect.objectContaining({ type: 'OptimisticLockError', aggregateId: id }),
        });
      }
      const events = await store.findByAggregateId(id);
      expect(events.map((event) => event.aggregateVersion)).toEqual([1]);
      expect(await rowCount()).toBe(1);
    });

    it('異なる集約への 50 並行 append で globalPosition が重複もギャップもなく採番される', async () => {
      const { store } = setup();

      await Promise.all(
        Array.from({ length: 50 }, async (_, n) => {
          const id = CounterId.generate();
          await appendOk(store, id, [created(id, n), created(id, n)], 0);
        }),
      );

      const positions = (await store.findAll(0, 1000)).map((event) => event.globalPosition);
      expect(positions.toSorted((a, b) => a - b)).toEqual(
        Array.from({ length: 100 }, (_, index) => index + 1),
      );
    });

    it('既存イベントがある状態で採番行が無い場合、max(globalPosition) からシードされる', async () => {
      const { store } = setup();
      const id = CounterId.generate();
      await appendOk(store, id, [created(id, 1)], 0);

      // 採番行を消して旧スキーマからの移行状態を再現する
      await postgres.pool.query('DELETE FROM event_global_sequence');

      const id2 = CounterId.generate();
      await appendOk(store, id2, [created(id2, 2)], 0);

      const positions = (await store.findAll(0, 100)).map((event) => event.globalPosition);
      expect(positions).toEqual([1, 2]);
    });
  });

  describe('コミット順逆転の防止(採番の直列化)', () => {
    it('採番済み・未コミットのトランザクションを後続が追い越せない', async () => {
      const { database, store } = setup();
      const slowId = CounterId.generate();
      const fastId = CounterId.generate();
      const { promise: slowAppended, resolve: markSlowAppended } = Promise.withResolvers<void>();

      // append を外側のトランザクションで包み、コミットを遅らせる
      const slow = database.transaction(async () => {
        await appendOk(store, slowId, [created(slowId, 1)], 0);
        markSlowAppended();
        await sleep(700);
      }); // ここでコミット → カウンタ行のロックを解放

      const fast = (async () => {
        await slowAppended;
        await appendOk(store, fastId, [created(fastId, 2)], 0);
      })();

      // slow が未コミットの間、fast はカウンタ行のロックで待たされるため
      // 「fast のイベントだけ見えて slow が抜けている」状態は観測されない
      await slowAppended;
      for (let i = 0; i < 5; i++) {
        const visible = await store.findAll(0, 100);
        expect(visible.map((event) => event.aggregateId)).not.toContain(fastId);
        await sleep(100);
      }

      await Promise.all([slow, fast]);

      const all = await store.findAll(0, 100);
      // 採番順 = コミット順: slow が先
      expect(all.map((event) => [event.aggregateId, event.globalPosition])).toEqual([
        [slowId, 1],
        [fastId, 2],
      ]);
    });
  });

  describe('ユニーク制約違反の翻訳', () => {
    it('事前チェックをすり抜けた競合は OptimisticLockError として raise される', async () => {
      const { database, store } = setup();
      const id = CounterId.generate();

      // REPEATABLE READ で古いスナップショットを掴んだまま append し、
      // その裏で別トランザクションが同一集約の version=1 を直接コミットする。
      // 事前チェック(スナップショット上 version=0)を通過し INSERT で
      // ユニーク制約違反になる = レース時の実経路を決定的に再現する
      const conflict = await either((raise) =>
        database.transaction(
          async (tx) => {
            // スナップショットを確定させる
            await tx.query('SELECT count(*) FROM events');

            // 別コネクションで競合行をコミット
            await postgres.pool.query(
              `INSERT INTO events (event_id, aggregate_id, aggregate_type, event_type, payload, metadata,
                                   occurred_at, global_position, aggregate_version)
               VALUES ($1, $2, 'Counter', 'CounterCreated', $3, $4, now(), 999999, 1)`,
              [randomUUID(), id, new Uint8Array(), new Uint8Array()],
            );

            return store.append(raise, id, 'Counter', [created(id, 1)], 0);
          },
          { isolationLevel: 'REPEATABLE READ' },
        ),
      );

      expect(conflict).toEqual({
        ok: false,
        error: {
          type: 'OptimisticLockError',
          aggregateId: id,
          expectedVersion: 0,
          actualVersion: 1,
        },
      });
    });
  });

  describe('BIGINT の変換', () => {
    it('Number の安全な整数範囲を超える値は例外にする(精度を失った値を返さない)', async () => {
      const { store } = setup();
      await postgres.pool.query(
        `INSERT INTO events (event_id, aggregate_id, aggregate_type, event_type, payload, metadata,
                             occurred_at, global_position, aggregate_version)
         VALUES ($1, $2, 'Counter', 'CounterCreated', $3, $4, now(), 9007199254740993, 1)`,
        [randomUUID(), CounterId.generate(), new Uint8Array(), new Uint8Array()],
      );

      await expect(store.getLatestGlobalPosition()).rejects.toThrow(/安全な整数/);
      await expect(store.findAll()).rejects.toThrow(/安全な整数/);
    });
  });
});
