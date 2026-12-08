// 移植元: framework-jdbc/src/main/kotlin/com/oghrk/es/messaging/TransactionalEventDispatcher.kt
// (移植元には単体テストが無いため、クラスのドキュメントに書かれた原子性の契約を PostgreSQL で検証する)
import {
  createAggregateTypeTopicResolver,
  type DomainEvent,
  type EventHandler,
  either,
  eventHandler,
  eventMetadata,
} from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  type CounterEvent,
  CounterId,
  counterEventSerializer,
} from '../../testing/fixtures/counter.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import {
  createPostgresDatabase,
  createPostgresEventStore,
  createPostgresOutboxStore,
  createTransactionalEventDispatcher,
  type PostgresDatabase,
} from '../src/index.ts';

const viewRejected = { type: 'ViewRejected', message: '負の初期値は受け付けない' } as const;

/** リードモデル(counter_view)を同じトランザクションで更新する同期ハンドラー */
const counterViewUpdater = (database: PostgresDatabase) =>
  eventHandler<CounterEvent>(({ on, onEvent }) => {
    on('CounterCreated', async (raise, event) => {
      if (event.initialValue < 0) {
        raise(viewRejected);
      }
      await database.transaction((tx) =>
        tx.query('INSERT INTO counter_view (id, value) VALUES ($1, $2)', [
          event.counterId,
          event.initialValue,
        ]),
      );
    });
    onEvent('CounterIncremented', async (_raise, event) => {
      await database.transaction((tx) =>
        tx.query('UPDATE counter_view SET value = value + $2 WHERE id = $1', [
          event.counterId,
          event.amount,
        ]),
      );
    });
  });

const created = (counterId: CounterId, initialValue: number): CounterEvent => ({
  type: 'CounterCreated',
  counterId,
  initialValue,
});
const incremented = (counterId: CounterId, amount: number): CounterEvent => ({
  type: 'CounterIncremented',
  counterId,
  amount,
});

describe.runIf(await dockerTestsEnabled())('TransactionalEventDispatcher', () => {
  const postgres = usePostgres({
    truncate: ['events', 'event_global_sequence', 'outbox', 'counter_view'],
  });
  beforeAll(async () => {
    await postgres.pool.query(
      'CREATE TABLE IF NOT EXISTS counter_view (id VARCHAR(36) PRIMARY KEY, value INT NOT NULL)',
    );
  });

  const setup = (
    options: {
      readonly publishMode?: 'SYNC' | 'OUTBOX' | 'BOTH';
      readonly syncHandlers?: readonly EventHandler[];
    } = {},
  ) => {
    const database = createPostgresDatabase(postgres.pool);
    const eventStore = createPostgresEventStore(database, counterEventSerializer);
    const outboxStore = createPostgresOutboxStore(database);
    const dispatcher = createTransactionalEventDispatcher({
      database,
      eventStore,
      eventSerializer: counterEventSerializer,
      outboxStore,
      topicResolver: createAggregateTypeTopicResolver(),
      syncHandlers: options.syncHandlers ?? [counterViewUpdater(database)],
      ...(options.publishMode !== undefined && { publishMode: options.publishMode }),
    });
    return { database, eventStore, outboxStore, dispatcher };
  };
  const dispatch = (
    dispatcher: ReturnType<typeof setup>['dispatcher'],
    counterId: CounterId,
    events: readonly DomainEvent[],
    expectedVersion: number,
  ) => either((raise) => dispatcher.dispatch(raise, counterId, 'Counter', events, expectedVersion));
  const view = async (id: string) =>
    (await postgres.pool.query('SELECT value FROM counter_view WHERE id = $1', [id])).rows[0];

  describe('SYNC(既定)', () => {
    it('イベントを保存し、同期ハンドラーでリードモデルを更新する', async () => {
      const { dispatcher, eventStore, outboxStore } = setup();
      const id = CounterId.generate();

      const result = await dispatch(dispatcher, id, [created(id, 10), incremented(id, 5)], 0);

      expect(result).toMatchObject({ ok: true, value: { newVersion: 2 } });
      expect(await eventStore.getAggregateVersion(id)).toBe(2);
      expect(await view(id)).toEqual({ value: 15 });
      // SYNC では Outbox に書き込まない
      expect(await outboxStore.findPending()).toEqual([]);
    });

    it('同期ハンドラーが raise したら、イベントの保存ごとロールバックする', async () => {
      const { dispatcher, eventStore } = setup();
      const id = CounterId.generate();

      const result = await dispatch(dispatcher, id, [created(id, -1)], 0);

      expect(result).toEqual({ ok: false, error: viewRejected });
      expect(await eventStore.getAggregateVersion(id)).toBe(0);
      expect(await view(id)).toBeUndefined();
    });

    it('楽観ロック競合では何も保存せず、ハンドラーも呼ばない', async () => {
      const { dispatcher, eventStore } = setup();
      const id = CounterId.generate();
      await dispatch(dispatcher, id, [created(id, 10)], 0);

      const result = await dispatch(dispatcher, id, [incremented(id, 5)], 0);

      expect(result).toMatchObject({ ok: false, error: { type: 'OptimisticLockError' } });
      expect(await eventStore.getAggregateVersion(id)).toBe(1);
      expect(await view(id)).toEqual({ value: 10 });
    });

    it('処理できないイベントにはハンドラーを呼ばない', async () => {
      const handled: string[] = [];
      const recorder: EventHandler = {
        canHandle: (event) => event.type === 'CounterCreated',
        handle: async (_raise, envelope) => {
          handled.push(envelope.payload.type);
        },
      };
      const { dispatcher } = setup({ syncHandlers: [recorder] });
      const id = CounterId.generate();

      await dispatch(dispatcher, id, [created(id, 1), incremented(id, 1)], 0);

      expect(handled).toEqual(['CounterCreated']);
    });
  });

  describe('OUTBOX', () => {
    it('イベントと Outbox エントリを保存し、同期ハンドラーは呼ばない', async () => {
      const { dispatcher, outboxStore } = setup({ publishMode: 'OUTBOX' });
      const id = CounterId.generate();
      const metadata = eventMetadata({ correlationId: 'corr-1' });

      const result = await either((raise) =>
        dispatcher.dispatch(
          raise,
          id,
          'Counter',
          [created(id, 10), incremented(id, 5)],
          0,
          metadata,
        ),
      );

      expect(result.ok).toBe(true);
      expect(await view(id)).toBeUndefined();
      const entries = await outboxStore.findPending();
      expect(entries).toMatchObject([
        {
          aggregateId: id,
          aggregateType: 'Counter',
          eventType: 'CounterCreated',
          topic: 'events.counter',
          partitionKey: id,
          status: 'PENDING',
        },
        { eventType: 'CounterIncremented' },
      ]);
      const [first] = entries;
      if (first === undefined) return expect.fail('Outbox エントリがありません');
      expect(counterEventSerializer.deserialize(first.payload, first.eventType, 1)).toEqual(
        created(id, 10),
      );
      expect(counterEventSerializer.deserializeMetadata(first.metadata)).toEqual(metadata);
    });

    it('Outbox への書き込みに失敗したら、イベントの保存もロールバックする', async () => {
      const { database, eventStore, outboxStore } = setup();
      // topic 列(VARCHAR(255))に収まらないトピックで、Outbox の INSERT を失敗させる
      const dispatcher = createTransactionalEventDispatcher({
        database,
        eventStore,
        eventSerializer: counterEventSerializer,
        outboxStore,
        topicResolver: {
          resolve: () => 'x'.repeat(300),
          resolvePartitionKey: (envelope) => envelope.aggregateId,
        },
        publishMode: 'OUTBOX',
      });
      const id = CounterId.generate();

      await expect(dispatch(dispatcher, id, [created(id, 10)], 0)).rejects.toThrow();

      expect(await eventStore.getAggregateVersion(id)).toBe(0);
    });
  });

  describe('BOTH', () => {
    it('同期ハンドラーと Outbox の両方を同じトランザクションで行う', async () => {
      const { dispatcher, outboxStore } = setup({ publishMode: 'BOTH' });
      const id = CounterId.generate();

      const result = await dispatch(dispatcher, id, [created(id, 10)], 0);

      expect(result.ok).toBe(true);
      expect(await view(id)).toEqual({ value: 10 });
      expect(await outboxStore.findPending()).toHaveLength(1);
    });

    it('同期ハンドラーが raise したら、Outbox にも書き込まない', async () => {
      const { dispatcher, outboxStore, eventStore } = setup({ publishMode: 'BOTH' });
      const id = CounterId.generate();

      const result = await dispatch(dispatcher, id, [created(id, -1)], 0);

      expect(result.ok).toBe(false);
      expect(await eventStore.getAggregateVersion(id)).toBe(0);
      expect(await outboxStore.findPending()).toEqual([]);
    });
  });

  describe('構成', () => {
    it('OUTBOX / BOTH では outboxStore と topicResolver が必須', () => {
      const database = createPostgresDatabase(postgres.pool);
      const eventStore = createPostgresEventStore(database, counterEventSerializer);
      const base = { database, eventStore, eventSerializer: counterEventSerializer };

      expect(() => createTransactionalEventDispatcher({ ...base, publishMode: 'OUTBOX' })).toThrow(
        'OutboxStore is required for OUTBOX or BOTH publish modes',
      );
      expect(() =>
        createTransactionalEventDispatcher({
          ...base,
          outboxStore: createPostgresOutboxStore(database),
          publishMode: 'BOTH',
        }),
      ).toThrow('TopicResolver is required for OUTBOX or BOTH publish modes');
      expect(() => createTransactionalEventDispatcher(base)).not.toThrow();
    });

    it('空のイベント列は何も保存せず、expectedVersion をそのまま返す', async () => {
      const { dispatcher } = setup({ publishMode: 'BOTH' });

      const result = await dispatch(dispatcher, CounterId.generate(), [], 3);

      expect(result).toEqual({
        ok: true,
        value: { newVersion: 3, globalPosition: 0, storedEvents: [] },
      });
    });

    it('withHandler はハンドラーを追加した新しいディスパッチャーを返す', async () => {
      const handled: string[] = [];
      const recorder: EventHandler = {
        canHandle: () => true,
        handle: async (_raise, envelope) => {
          handled.push(envelope.payload.type);
        },
      };
      const { dispatcher } = setup();
      const extended = dispatcher.withHandler(recorder);
      const id = CounterId.generate();

      await dispatch(dispatcher, id, [created(id, 1)], 0);
      expect(handled).toEqual([]);
      await dispatch(extended, id, [incremented(id, 1)], 1);
      expect(handled).toEqual(['CounterIncremented']);
      expect(await view(id)).toEqual({ value: 2 });
    });

    it('withPublishMode は公開モードを変えた新しいディスパッチャーを返す', async () => {
      const { dispatcher, outboxStore } = setup();
      const id = CounterId.generate();

      await dispatch(dispatcher.withPublishMode('OUTBOX'), id, [created(id, 1)], 0);

      expect(await outboxStore.findPending()).toHaveLength(1);
      expect(await view(id)).toBeUndefined();
    });

    it('withPublishMode でも OUTBOX の必須項目を検証する', () => {
      const database = createPostgresDatabase(postgres.pool);
      const dispatcher = createTransactionalEventDispatcher({
        database,
        eventStore: createPostgresEventStore(database, counterEventSerializer),
        eventSerializer: counterEventSerializer,
      });

      expect(() => dispatcher.withPublishMode('OUTBOX')).toThrow('OutboxStore is required');
    });
  });
});
