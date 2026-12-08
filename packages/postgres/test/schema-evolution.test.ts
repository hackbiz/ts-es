// 移植元:
// - integration-tests/src/test/kotlin/com/oghrk/es/integration/schemaevolution/SchemaEvolutionTest.kt
// - integration-tests/src/test/kotlin/com/oghrk/es/integration/schemaevolution/EvolutionFixtures.kt
//
// スキーマ進化の3シナリオで、保存済みイベントを壊さずに読めることを実証する。
// 「進化前のコードで保存されたイベント」は、旧フォーマットの JSON と旧 eventType を events テーブルへ
// 直接挿入して表現する(同じコードベースに新旧の定義は共存できないため)。
//
// 1. イベントのリネーム(defineEvent の type + aliases)
// 2. 省略可能なフィールドの追加(移植元の nullable フィールド。TS ではスキーマで省略可能にする)
// 3. 必須フィールドの追加(defineEvent の defaults、またはアップキャスター)
import { randomUUID } from 'node:crypto';
import {
  type AggregateId,
  createEventSerializer,
  createEventUpcasterChain,
  createVersionedEventSerializer,
  defineAggregateId,
  defineEvent,
  type EventOf,
  type EventSerializer,
  either,
  eventEnvelope,
  jsonObjectUpcaster,
} from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresEventStore } from '../src/index.ts';

const LedgerId = defineAggregateId('LedgerId');
type LedgerId = AggregateId<'LedgerId'>;
const ledgerId = z.string().transform((value) => LedgerId.unsafeFrom(value));

/** シナリオ1: 旧 type `LedgerOpened` で保存されたイベントを、安定識別子 + aliases で読む */
const AccountLedgerOpened = defineEvent({
  type: 'ledger.opened',
  aliases: ['LedgerOpened'],
  schema: z.object({ ledgerId, owner: z.string() }),
});
type AccountLedgerOpened = EventOf<typeof AccountLedgerOpened>;

/** シナリオ2: 後から追加した `memo` を持たない旧イベントは、memo なしで復元される */
const LedgerEntryAdded = defineEvent({
  type: 'LedgerEntryAdded',
  schema: z.object({ ledgerId, amount: z.number(), memo: z.string().optional() }),
});
type LedgerEntryAdded = EventOf<typeof LedgerEntryAdded>;

/** シナリオ3: 後から追加した `currency` を持たない旧イベントは、defaults の値で復元される */
const LedgerClosed = defineEvent({
  type: 'LedgerClosed',
  schema: z.object({ ledgerId, currency: z.string() }),
  defaults: { currency: 'JPY' },
});

const serializer = createEventSerializer([AccountLedgerOpened, LedgerEntryAdded, LedgerClosed]);

describe.runIf(await dockerTestsEnabled())('スキーマ進化', () => {
  const postgres = usePostgres({ truncate: ['events', 'event_global_sequence'] });
  const store = () => createPostgresEventStore(createPostgresDatabase(postgres.pool), serializer);

  /** 進化前のコードが保存したイベントを再現する(旧フォーマットの JSON を直接挿入する) */
  const insertLegacyEvent = async (
    aggregateId: LedgerId,
    eventType: string,
    payload: object,
    schemaVersion = 1,
  ) => {
    await postgres.pool.query(
      `INSERT INTO events (event_id, aggregate_id, aggregate_type, event_type, payload, metadata,
                           occurred_at, global_position, aggregate_version, event_schema_version)
       VALUES ($1, $2, 'Ledger', $3, $4, $5, $6, 1, 1, $7)`,
      [
        randomUUID(),
        aggregateId,
        eventType,
        Buffer.from(JSON.stringify(payload)),
        Buffer.from('{}'),
        new Date().toISOString(),
        schemaVersion,
      ],
    );
  };

  /** 集約の唯一のイベントを読み出してデシリアライズする */
  const readSingle = async (aggregateId: LedgerId, deserializer: EventSerializer = serializer) => {
    const [stored, ...rest] = await store().findByAggregateId(aggregateId);
    if (stored === undefined || rest.length > 0) expect.fail('イベントが1件ではありません');
    return deserializer.deserialize(stored.payload, stored.eventType, stored.schemaVersion);
  };

  describe('シナリオ1: イベントのリネーム', () => {
    it('旧識別子で保存されたイベントがリネーム後の定義で読める', async () => {
      const id = LedgerId.generate();
      // 旧コード(type: 'LedgerOpened')で保存されたイベント
      await insertLegacyEvent(id, 'LedgerOpened', { ledgerId: id, owner: 'alice' });

      expect(await readSingle(id)).toEqual({
        type: 'ledger.opened',
        ledgerId: id,
        owner: 'alice',
      } satisfies AccountLedgerOpened);
    });

    it('新規イベントは安定識別子で保存される(以後のリネームに耐える)', async () => {
      const id = LedgerId.generate();
      const event: AccountLedgerOpened = { type: 'ledger.opened', ledgerId: id, owner: 'bob' };

      const result = await either((raise) =>
        store().append(
          raise,
          id,
          'Ledger',
          [eventEnvelope({ payload: event, aggregateId: id, aggregateType: 'Ledger' })],
          0,
        ),
      );

      expect(result.ok).toBe(true);
      const [stored] = await store().findByAggregateId(id);
      expect(stored?.eventType).toBe('ledger.opened');
    });

    it('旧識別子で保存されたイベントに新名で登録したアップキャスターが適用される', async () => {
      const id = LedgerId.generate();
      await insertLegacyEvent(id, 'LedgerOpened', { ledgerId: id, owner: 'old-format-owner' });
      const versioned = createVersionedEventSerializer(
        serializer,
        createEventUpcasterChain([
          // アップキャスターは現在の正規識別子(安定識別子)で登録する
          jsonObjectUpcaster({
            eventType: 'ledger.opened',
            fromVersion: 1,
            toVersion: 2,
            upcast: (tree) => ({ ...tree, owner: 'upcasted-owner' }),
          }),
        ]),
      );

      expect(await readSingle(id, versioned)).toMatchObject({
        type: 'ledger.opened',
        owner: 'upcasted-owner',
      });
    });
  });

  describe('シナリオ2: 省略可能なフィールドの追加', () => {
    it('追加フィールドを持たない旧イベントは、そのフィールドなしで復元される', async () => {
      const id = LedgerId.generate();
      // memo フィールド追加前に保存されたイベント
      await insertLegacyEvent(id, 'LedgerEntryAdded', { ledgerId: id, amount: 100 });

      expect(await readSingle(id)).toEqual({
        type: 'LedgerEntryAdded',
        ledgerId: id,
        amount: 100,
      } satisfies LedgerEntryAdded);
    });

    it('新フォーマット(フィールドあり)のラウンドトリップも維持される', () => {
      const event: LedgerEntryAdded = {
        type: 'LedgerEntryAdded',
        ledgerId: LedgerId.generate(),
        amount: 50,
        memo: 'lunch',
      };

      const restored = serializer.deserialize(serializer.serialize(event), 'LedgerEntryAdded', 1);

      expect(restored).toEqual(event);
    });
  });

  describe('シナリオ3: 必須フィールドの追加', () => {
    it('追加フィールドを持たない旧イベントは defaults の値で復元される', async () => {
      const id = LedgerId.generate();
      // currency フィールド追加前に保存されたイベント
      await insertLegacyEvent(id, 'LedgerClosed', { ledgerId: id });

      expect(await readSingle(id)).toEqual({ type: 'LedgerClosed', ledgerId: id, currency: 'JPY' });
    });

    it('アップキャスターで値を与える経路でも復元できる(schemaVersion の進化)', async () => {
      const id = LedgerId.generate();
      await insertLegacyEvent(id, 'LedgerClosed', { ledgerId: id }, 1);
      const versioned = createVersionedEventSerializer(
        serializer,
        createEventUpcasterChain([
          jsonObjectUpcaster({
            eventType: 'LedgerClosed',
            fromVersion: 1,
            toVersion: 2,
            upcast: (tree) => ({ ...tree, currency: 'USD' }),
          }),
        ]),
      );

      expect(await readSingle(id, versioned)).toMatchObject({ currency: 'USD' });
    });
  });
});
