// 移植元:
// - integration-tests/src/test/kotlin/com/oghrk/es/integration/MultiInstanceEventStoreTest.kt
// - integration-tests/src/test/kotlin/com/oghrk/es/integration/IntegrationFixtures.kt(ItemId / ItemNumbered)
//
// イベントストアのマルチインスタンスでの正しさ + PostgreSQL の障害注入。
// 同じ PostgreSQL に対して、別々の Pool(= 別プロセス相当の接続)から作った 2 つのイベントストアで
// 並行に append し、globalPosition の重複・ギャップ・コミット順の逆転(追従読み出しの読み飛ばし)が
// ないことを検証する。
import {
  type AggregateId,
  createEventSerializer,
  defineAggregateId,
  defineEvent,
  type EventOf,
  type EventStore,
  either,
  eventEnvelope,
} from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { endPool, usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresEventStore } from '../src/index.ts';

const ItemId = defineAggregateId('ItemId');
type ItemId = AggregateId<'ItemId'>;

/** 連番 `sequence` で同じ集約の中の順序を検証できるイベント */
const ItemNumbered = defineEvent({
  type: 'ItemNumbered',
  schema: z.object({
    itemId: z.string().transform((value) => ItemId.unsafeFrom(value)),
    sequence: z.number(),
  }),
});
type ItemNumbered = EventOf<typeof ItemNumbered>;

const serializer = createEventSerializer([ItemNumbered]);

const append = (store: EventStore, itemId: ItemId, sequence: number, expectedVersion: number) =>
  either((raise) =>
    store.append(
      raise,
      itemId,
      'Item',
      [
        eventEnvelope<ItemNumbered>({
          payload: { type: 'ItemNumbered', itemId, sequence },
          aggregateId: itemId,
          aggregateType: 'Item',
        }),
      ],
      expectedVersion,
    ),
  );

/** 1 つの集約に eventCount 件のイベントを 1 件ずつ append する */
const appendAggregate = async (store: EventStore, eventCount: number) => {
  const itemId = ItemId.generate();
  for (let version = 0; version < eventCount; version++) {
    const result = await append(store, itemId, version + 1, version);
    expect(result.ok).toBe(true);
  }
};

const range = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

describe.runIf(await dockerTestsEnabled())('マルチインスタンスのイベントストア', () => {
  const postgres = usePostgres({ truncate: ['events', 'event_global_sequence'] });

  describe('シナリオ①: 2 インスタンスからの並行 append', () => {
    it('globalPosition が一意で欠番がなく、追従する読み出しに読み飛ばしが発生しない', async () => {
      const otherPool = new Pool({ connectionString: postgres.connectionString, max: 20 });
      try {
        const storeA = createPostgresEventStore(createPostgresDatabase(postgres.pool), serializer);
        const storeB = createPostgresEventStore(createPostgresDatabase(otherPool), serializer);
        const totalEvents = 40 * 3; // 2 インスタンス × 20 集約 × 3 イベント

        // 追従するプロジェクション: findAll(fromPosition) でポジションを進めながら読む
        // (ProjectionManager と同じ追跡方式)。コミット順の逆転があればここで読み飛ばす
        const seenPositions: number[] = [];
        let appending = true;
        const follow = async () => {
          let position = 0;
          while (appending || seenPositions.length < totalEvents) {
            for (const stored of await storeA.findAll(position, 50)) {
              seenPositions.push(stored.globalPosition);
              position = stored.globalPosition;
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        };
        const projector = follow();

        // 2 インスタンスから並行に投入する
        await Promise.all([
          ...Array.from({ length: 20 }, () => appendAggregate(storeA, 3)),
          ...Array.from({ length: 20 }, () => appendAggregate(storeB, 3)),
        ]).finally(() => {
          appending = false;
        });
        await projector;

        // 読み飛ばし・重複・順序の逆転がない(観測した列がそのまま 1..N の連番)
        expect(seenPositions).toEqual(range(totalEvents));

        // DB 上でも一意で欠番がない
        const stored = await storeA.findAll(0, 1000);
        expect(stored).toHaveLength(totalEvents);
        expect(stored.map((event) => event.globalPosition).toSorted((a, b) => a - b)).toEqual(
          range(totalEvents),
        );

        // 集約ごとに aggregateVersion が連番
        const versionsByAggregate = Map.groupBy(stored, (event) => event.aggregateId);
        for (const events of versionsByAggregate.values()) {
          expect(events.map((event) => event.aggregateVersion).toSorted((a, b) => a - b)).toEqual([
            1, 2, 3,
          ]);
        }
      } finally {
        await endPool(otherPool);
      }
    });
  });

  describe('シナリオ③: PostgreSQL の一時停止と再開', () => {
    it('停止中の append は例外で可視化され、再開後は整合した採番が続く', async () => {
      // 停止中の append をタイムアウトで素早く失敗させる(移植元の socketTimeout=5 に当たる)
      const pool = new Pool({
        connectionString: postgres.connectionString,
        query_timeout: 5_000,
        connectionTimeoutMillis: 5_000,
      });
      // 停止中に切れた接続のエラーはプールのイベントとして届く(テストでは append の失敗で確かめる)
      pool.on('error', () => {});
      try {
        const store = createPostgresEventStore(createPostgresDatabase(pool), serializer);
        expect((await append(store, ItemId.generate(), 1, 0)).ok).toBe(true);

        await postgres.pause();
        try {
          // 停止中の append は黙って成功したことにならず、失敗が見える
          await expect(append(store, ItemId.generate(), 1, 0)).rejects.toThrow();
        } finally {
          await postgres.unpause();
        }

        // 再開後は append が成功し、失敗した試行の影響(欠番・重複)が残らない
        const itemId = ItemId.generate();
        await vi.waitFor(
          async () => {
            expect((await append(store, itemId, 1, 0)).ok).toBe(true);
          },
          { timeout: 15_000, interval: 500 },
        );

        const positions = (await store.findAll(0, 100)).map((event) => event.globalPosition);
        expect(positions.toSorted((a, b) => a - b)).toEqual(range(positions.length));
      } finally {
        await endPool(pool);
      }
    }, 60_000);
  });
});
