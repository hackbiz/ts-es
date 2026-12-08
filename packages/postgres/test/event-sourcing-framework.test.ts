// 移植元: framework-jdbc/src/test/kotlin/com/oghrk/es/config/EventSourcingFrameworkTest.kt
//
// 移植元は SQLite のインメモリ DB で動かすが、ここでは既定の配線(PostgreSQL 実装)まで PostgreSQL で検証する。
// 移植しないテスト:
// - versioning とバイナリ codec の組み合わせ(TS のシリアライザは codec を公開しないため、codec は versioning に明示する)
// - eventSerializer 未設定時の ServiceLoader による自動発見(KSP を移植しないため eventSerializer は必須)
// - requiredTables / createSchema(マイグレーション SQL が唯一の定義のため移植しない)
// - close() の冪等性と、未アクセスの lazy コンポーネントを close() で初期化しないこと
//   (close() は移植せず、構成要素は構築時に作る。代わりに構成の誤りが構築時に例外になることを検証する)
import {
  aggregateSnapshot,
  type CommandBus,
  type CommandBusMiddleware,
  createAggregateTypeTopicResolver,
  defineStoredEventProjector,
  type EventStore,
  either,
  eventCountSnapshotStrategy,
  eventHandler,
  type Instrumentation,
  jsonObjectUpcaster,
  neverSnapshotStrategy,
  type OutboxRelay,
  type SnapshotHandler,
  type SnapshotStore,
  simpleCommandBusBuilder,
  snapshotRequest,
} from '@ts-es/core';
import {
  createInMemoryCommandIdempotencyStore,
  createInMemoryEventStore,
  createInMemoryOutboxStore,
  createInMemoryProjectionCheckpoint,
  createInMemorySagaStore,
  createInMemorySnapshotRequestStore,
  createInMemorySnapshotStore,
  createRecordingEventPublisher,
  dockerTestsEnabled,
} from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  type CounterCreated,
  type CounterEvent,
  CounterId,
  counterEventSerializer,
  counterSnapshotSerializer,
  createCounter,
} from '../../testing/fixtures/counter.ts';
import {
  type CreateCounterCommand,
  createCounterCommand,
  createCounterHandler,
} from '../../testing/fixtures/counter-commands.ts';
import {
  type OrderPlaced,
  orderSaga,
  orderSagaCommandSerializer,
  orderSagaStateSerializer,
} from '../../testing/fixtures/order-saga.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import {
  createEventSourcingFramework,
  createPostgresDatabase,
  createPostgresSagaStore,
  type EventSourcingFrameworkOptions,
  type FrameworkComponents,
} from '../src/index.ts';

/** テスト用 no-op StoredEventProjector */
const noOpProjector = (projectorId: string) =>
  defineStoredEventProjector({ projectorId, handledEventTypes: [], project: async () => {} });

/** テスト用 SnapshotHandler。生成を依頼された集約 ID を記録する */
const recordingSnapshotHandler = (): SnapshotHandler & { readonly generated: string[] } => {
  const generated: string[] = [];
  return {
    aggregateType: 'Counter',
    generated,
    generateSnapshot: async (aggregateId) => {
      generated.push(aggregateId);
      return aggregateSnapshot({ aggregateId, aggregateType: 'Counter', version: 1, state: {} });
    },
  };
};

/** CounterCreated を受け取ったことを記録する同期ハンドラー */
const recordingCreatedHandler = () => {
  const handled: CounterCreated[] = [];
  const handler = eventHandler<CounterEvent>(({ onEvent }) => {
    onEvent('CounterCreated', (_raise, event) => {
      handled.push(event);
    });
  });
  return { handled, handler };
};

describe.runIf(await dockerTestsEnabled())('EventSourcingFramework', () => {
  const postgres = usePostgres({
    truncate: [
      'events',
      'event_global_sequence',
      'outbox',
      'snapshots',
      'snapshot_requests',
      'projection_checkpoints',
      'saga_states',
      'saga_pending_commands',
    ],
  });

  const framework = (
    options: Omit<EventSourcingFrameworkOptions, 'database' | 'eventSerializer'> = {},
  ) =>
    createEventSourcingFramework({
      database: createPostgresDatabase(postgres.pool),
      eventSerializer: counterEventSerializer,
      ...options,
    });

  const dispatchCreated = (es: ReturnType<typeof framework>, counterId: CounterId, value: number) =>
    either((raise) =>
      es.eventDispatcher.dispatch(
        raise,
        counterId,
        'Counter',
        createCounter(counterId, value).events,
        0,
      ),
    );

  describe('最小構成', () => {
    it('eventSerializer のみでビルドでき、既定の PostgreSQL のイベントストアに保存される', async () => {
      const es = framework();

      expect(es.eventSerializer).toBe(counterEventSerializer);
      const counterId = CounterId.generate();
      expect((await dispatchCreated(es, counterId, 42)).ok).toBe(true);

      const { rows } = await postgres.pool.query('SELECT aggregate_id FROM events');
      expect(rows).toEqual([{ aggregate_id: counterId }]);
      expect(await es.eventStore.findByAggregateId(counterId)).toHaveLength(1);
    });

    it('オプションコンポーネントは undefined', () => {
      const es = framework();

      expect(es.snapshotSerializer).toBeUndefined();
      expect(es.snapshotStore).toBeUndefined();
      expect(es.outboxStore).toBeUndefined();
      expect(es.commandIdempotencyStore).toBeUndefined();
      expect(es.outboxRelay).toBeUndefined();
      expect(es.projectionManager).toBeUndefined();
      expect(es.sagaManager).toBeUndefined();
      expect(es.sagaCommandWorker).toBeUndefined();
      expect(es.snapshotRequestStore).toBeUndefined();
      expect(es.snapshotWorker).toBeUndefined();
      expect(es.upcasterChain).toBeUndefined();
    });

    it('デフォルトのスナップショット戦略は neverSnapshotStrategy', () => {
      expect(framework().snapshotStrategy).toBe(neverSnapshotStrategy);
    });
  });

  describe('カスタムEventStore', () => {
    it('ファクトリが FrameworkComponents 経由で database と eventSerializer を受け取る', () => {
      const database = createPostgresDatabase(postgres.pool);
      let received: FrameworkComponents | undefined;

      const es = createEventSourcingFramework({
        database,
        eventSerializer: counterEventSerializer,
        eventStore: (components) => {
          received = components;
          return createInMemoryEventStore(components.eventSerializer);
        },
      });

      expect(received?.eventSerializer).toBe(es.eventSerializer);
      expect(received?.database).toBe(database);
    });
  });

  describe('バージョニング統合', () => {
    const counterCreatedV1ToV2 = jsonObjectUpcaster({
      eventType: 'CounterCreated',
      fromVersion: 1,
      toVersion: 2,
      upcast: (tree) => tree,
    });

    it('versioning 設定時に eventSerializer がアップキャスト対応になり、ファクトリにも渡る', () => {
      let received: FrameworkComponents | undefined;
      const es = framework({
        versioning: {
          upcasters: [counterCreatedV1ToV2],
          currentVersions: { CounterIncremented: 3 },
        },
        eventStore: (components) => {
          received = components;
          return createInMemoryEventStore(components.eventSerializer);
        },
      });

      expect(es.eventSerializer).not.toBe(counterEventSerializer);
      expect(es.eventSerializer.currentSchemaVersion('CounterCreated')).toBe(2);
      expect(es.eventSerializer.currentSchemaVersion('CounterIncremented')).toBe(3);
      expect(es.upcasterChain?.getCurrentVersion('CounterCreated')).toBe(2);
      expect(received?.eventSerializer).toBe(es.eventSerializer);
      expect(received?.upcasterChain).toBe(es.upcasterChain);
    });

    it('versioning 未設定時はベースの EventSerializer がそのまま使われる', () => {
      const es = framework();

      expect(es.eventSerializer).toBe(counterEventSerializer);
      expect(es.upcasterChain).toBeUndefined();
    });
  });

  describe('イベントディスパッチ統合', () => {
    it('eventDispatcher でイベントを保存し、同期ハンドラーを呼ぶ', async () => {
      const { handled, handler } = recordingCreatedHandler();
      const es = framework({
        eventStore: (components) => createInMemoryEventStore(components.eventSerializer),
        syncHandlers: [handler],
      });

      const counterId = CounterId.generate();
      expect((await dispatchCreated(es, counterId, 42)).ok).toBe(true);

      // イベントがストアに保存された
      expect(await es.eventStore.findByAggregateId(counterId)).toHaveLength(1);
      // 同期ハンドラーが呼ばれた
      expect(handled.map((event) => event.initialValue)).toEqual([42]);
    });

    it('processManagers のファクトリにはプロセスマネージャーを含まないベースディスパッチャーが渡る', async () => {
      // CounterCreated を受けて、別のカウンターの CounterCreated を dispatch するプロセスマネージャー
      const derived = CounterId.generate();
      const { handled, handler } = recordingCreatedHandler();
      const es = framework({
        syncHandlers: [handler],
        processManagers: [
          (dispatcher) =>
            eventHandler<CounterEvent>(({ onEvent }) => {
              onEvent('CounterCreated', async (raise, event) => {
                if (event.counterId === derived) return;
                await dispatcher.dispatch(
                  raise,
                  derived,
                  'Counter',
                  createCounter(derived, event.initialValue * 10).events,
                  0,
                );
              });
            }),
        ],
      });

      const counterId = CounterId.generate();
      expect((await dispatchCreated(es, counterId, 1)).ok).toBe(true);

      expect(await es.eventStore.findByAggregateId(derived)).toHaveLength(1);
      // ベースディスパッチャーにも同期ハンドラーは登録されている
      expect(handled.map((event) => event.initialValue)).toEqual([1, 10]);
    });
  });

  describe('EventDispatchMiddleware統合', () => {
    it('applyMiddleware で end-to-end に動作する', async () => {
      const { handled, handler } = recordingCreatedHandler();
      const es = framework({ syncHandlers: [handler] });
      const commandBus = es.applyMiddleware(
        simpleCommandBusBuilder().register('CreateCounter', createCounterHandler).build(),
      );

      const counterId = CounterId.generate();
      const result = await either((raise) =>
        commandBus.dispatch(raise, createCounterCommand({ counterId, initialValue: 7 })),
      );

      expect(result.ok && result.value.aggregate.value).toBe(7);
      // イベントがストアに保存された
      expect(await es.eventStore.findByAggregateId(counterId)).toHaveLength(1);
      // 同期ハンドラーが呼ばれた
      expect(handled).toHaveLength(1);
    });

    it('eventDispatchMiddleware() を手で適用してもイベントが保存される', async () => {
      const es = framework();
      const bus = simpleCommandBusBuilder().register('CreateCounter', createCounterHandler).build();
      const commandBus: CommandBus = {
        dispatch: (raise, command) => es.eventDispatchMiddleware().intercept(raise, command, bus),
      };

      const counterId = CounterId.generate();
      await either((raise) => commandBus.dispatch(raise, createCounterCommand({ counterId })));

      expect(await es.eventStore.findByAggregateId(counterId)).toHaveLength(1);
    });
  });

  describe('commandBus()', () => {
    it('EventDispatchMiddleware が自動適用され、登録忘れなしでイベントが保存される', async () => {
      const es = framework();
      const commandBus = es.commandBus((builder) =>
        builder.register<CreateCounterCommand>('CreateCounter', createCounterHandler),
      );

      const counterId = CounterId.generate();
      const result = await either((raise) =>
        commandBus.dispatch(raise, createCounterCommand({ counterId, initialValue: 3 })),
      );

      expect(result.ok).toBe(true);
      expect(await es.eventStore.findByAggregateId(counterId)).toHaveLength(1);
    });

    it('commandIdempotencyStore を設定すると同じ commandId の二重投入を DuplicateCommand で拒否する', async () => {
      const store = createInMemoryCommandIdempotencyStore();
      const es = framework({ commandIdempotencyStore: store });
      const commandBus = es.commandBus((builder) =>
        builder.register<CreateCounterCommand>('CreateCounter', createCounterHandler),
      );
      const command = createCounterCommand();

      expect((await either((raise) => commandBus.dispatch(raise, command))).ok).toBe(true);
      const second = await either((raise) => commandBus.dispatch(raise, command));

      expect(es.commandIdempotencyStore).toBe(store);
      expect(second).toMatchObject({ ok: false, error: { type: 'DuplicateCommand' } });
      expect(await es.eventStore.findByAggregateId(command.counterId)).toHaveLength(1);
    });
  });

  describe('計測(metrics / tracing)', () => {
    /** 適用の順序を記録する Instrumentation */
    const recordingInstrumentation = (name: string, order: string[]): Instrumentation => {
      const middleware: CommandBusMiddleware = {
        intercept: (raise, command, next) => {
          order.push(`${name}:command`);
          return next.dispatch(raise, command);
        },
      };
      return {
        eventStore: (store: EventStore): EventStore => ({
          ...store,
          append: (raise, aggregateId, aggregateType, envelopes, expectedVersion) => {
            order.push(`${name}:append`);
            return store.append(raise, aggregateId, aggregateType, envelopes, expectedVersion);
          },
        }),
        snapshotStore: (store: SnapshotStore): SnapshotStore => ({
          ...store,
          load: (aggregateId, aggregateType) => {
            order.push(`${name}:load`);
            return store.load(aggregateId, aggregateType);
          },
        }),
        outboxRelay: (relay: OutboxRelay): OutboxRelay => ({
          ...relay,
          processOnce: () => {
            order.push(`${name}:processOnce`);
            return relay.processOnce();
          },
        }),
        commandBusMiddleware: middleware,
        projectionManager: () => {
          order.push(`${name}:projection`);
        },
      };
    };

    it('ストアは tracing → metrics の順に包み、ミドルウェアは tracing → metrics → eventDispatch の順に適用する', async () => {
      const order: string[] = [];
      const es = framework({
        tracing: recordingInstrumentation('tracing', order),
        metrics: recordingInstrumentation('metrics', order),
        snapshotStore: () => createInMemorySnapshotStore(),
        outboxStore: createInMemoryOutboxStore(),
        eventPublisher: createRecordingEventPublisher(),
        projection: { projectors: [noOpProjector('p1')] },
      });
      expect(order).toEqual(['tracing:projection', 'metrics:projection']);
      order.length = 0;

      const commandBus = es.commandBus((builder) =>
        builder.register<CreateCounterCommand>('CreateCounter', createCounterHandler),
      );
      await either((raise) => commandBus.dispatch(raise, createCounterCommand()));
      await es.snapshotStore?.load('a1', 'Counter');
      await es.outboxRelay?.processOnce();

      expect(order).toEqual([
        'tracing:command',
        'metrics:command',
        // ストアは最外が metrics(metrics が後に適用されるため)
        'metrics:append',
        'tracing:append',
        'metrics:load',
        'tracing:load',
        'metrics:processOnce',
        'tracing:processOnce',
      ]);
    });

    it('計測を設定しなければストアを包まない', () => {
      const eventStore = createInMemoryEventStore(counterEventSerializer);
      const snapshotStore = createInMemorySnapshotStore();
      const es = framework({ eventStore: () => eventStore, snapshotStore: () => snapshotStore });

      expect(es.eventStore).toBe(eventStore);
      expect(es.snapshotStore).toBe(snapshotStore);
    });
  });

  describe('スナップショット設定', () => {
    it('snapshotStore, snapshotSerializer, snapshotStrategy が反映される', () => {
      const snapshotStore = createInMemorySnapshotStore();
      const strategy = eventCountSnapshotStrategy({ eventCountThreshold: 50 });
      const es = framework({
        snapshotSerializer: counterSnapshotSerializer,
        snapshotStore: () => snapshotStore,
        snapshotStrategy: strategy,
      });

      expect(es.snapshotSerializer).toBe(counterSnapshotSerializer);
      expect(es.snapshotStore).toBe(snapshotStore);
      expect(es.snapshotStrategy).toBe(strategy);
    });

    it('snapshotStore のファクトリが FrameworkComponents 経由で snapshotSerializer を受け取る', () => {
      let received: FrameworkComponents | undefined;
      framework({
        snapshotSerializer: counterSnapshotSerializer,
        snapshotStore: (components) => {
          received = components;
          return createInMemorySnapshotStore();
        },
      });

      expect(received?.snapshotSerializer).toBe(counterSnapshotSerializer);
    });

    it('snapshotSerializer 設定時はファクトリ未設定でも PostgreSQL のスナップショットストアが配線される', async () => {
      const es = framework({ snapshotSerializer: counterSnapshotSerializer });
      const counterId = CounterId.generate();

      await es.snapshotStore?.save(
        aggregateSnapshot({
          aggregateId: counterId,
          aggregateType: 'Counter',
          version: 1,
          state: { id: counterId, value: 5, version: 1 },
        }),
      );

      const { rows } = await postgres.pool.query('SELECT aggregate_id FROM snapshots');
      expect(rows).toEqual([{ aggregate_id: counterId }]);
    });
  });

  describe('スナップショットワーカー', () => {
    it('snapshotRequestStore とワーカーが同じリクエストストアを使う', async () => {
      const requestStore = createInMemorySnapshotRequestStore();
      const handler = recordingSnapshotHandler();
      const es = framework({
        snapshotStore: () => createInMemorySnapshotStore(),
        snapshotWorker: { requestStore, handlers: [handler] },
      });

      expect(es.snapshotRequestStore).toBe(requestStore);
      await es.snapshotRequestStore?.save(
        snapshotRequest({ aggregateId: 'c1', aggregateType: 'Counter', aggregateVersion: 1 }),
      );
      expect(await es.snapshotWorker?.processOnce()).toBe(1);
      expect(handler.generated).toEqual(['c1']);
    });

    it('リクエストストアの既定は PostgreSQL 実装', async () => {
      const es = framework({
        snapshotSerializer: counterSnapshotSerializer,
        snapshotWorker: { handlers: [recordingSnapshotHandler()] },
      });

      await es.snapshotRequestStore?.save(
        snapshotRequest({ aggregateId: 'c1', aggregateType: 'Counter', aggregateVersion: 1 }),
      );

      const { rows } = await postgres.pool.query('SELECT aggregate_id FROM snapshot_requests');
      expect(rows).toEqual([{ aggregate_id: 'c1' }]);
    });

    it('snapshotStore が無ければ構築時に例外を投げる', () => {
      expect(() =>
        framework({ snapshotWorker: { handlers: [recordingSnapshotHandler()] } }),
      ).toThrow('SnapshotStore is required for SnapshotWorker');
    });

    it('ハンドラーが無ければ構築時に例外を投げる', () => {
      expect(() =>
        framework({
          snapshotStore: () => createInMemorySnapshotStore(),
          snapshotWorker: { handlers: [] },
        }),
      ).toThrow('At least one SnapshotHandler must be configured');
    });
  });

  describe('Outbox', () => {
    it('PublishMode OUTBOX で outboxStore に書き込む', async () => {
      const outboxStore = createInMemoryOutboxStore();
      const es = framework({
        outboxStore,
        topicResolver: createAggregateTypeTopicResolver(),
        publishMode: 'OUTBOX',
      });

      expect(es.outboxStore).toBe(outboxStore);
      expect((await dispatchCreated(es, CounterId.generate(), 10)).ok).toBe(true);
      expect(outboxStore.all()).toHaveLength(1);
    });

    it('outboxStore と eventPublisher が揃うと Outbox Relay を配線する', async () => {
      const outboxStore = createInMemoryOutboxStore();
      const eventPublisher = createRecordingEventPublisher();
      const es = framework({
        outboxStore,
        eventPublisher,
        topicResolver: createAggregateTypeTopicResolver(),
        publishMode: 'OUTBOX',
      });

      await dispatchCreated(es, CounterId.generate(), 10);
      expect(await es.outboxRelay?.processOnce()).toBe(1);
      expect(eventPublisher.published).toHaveLength(1);
    });

    it('eventPublisher が無ければ Outbox Relay は undefined', () => {
      expect(framework({ outboxStore: createInMemoryOutboxStore() }).outboxRelay).toBeUndefined();
    });
  });

  describe('Projection', () => {
    it('チェックポイントの既定は PostgreSQL 実装', async () => {
      const es = framework({ projection: { projectors: [noOpProjector('p1')] } });
      await dispatchCreated(es, CounterId.generate(), 1);

      await es.projectionManager?.catchUpAll();

      const { rows } = await postgres.pool.query(
        'SELECT projector_id, last_position FROM projection_checkpoints',
      );
      expect(rows).toEqual([{ projector_id: 'p1', last_position: '1' }]);
    });

    it('Projector が無ければ構築時に例外を投げる', () => {
      expect(() => framework({ projection: { projectors: [] } })).toThrow(
        'At least one projector must be configured',
      );
    });
  });

  describe('Saga', () => {
    it('sagaManager を配線し、commandSerializer と commandDispatcher で at-least-once 配送になる', async () => {
      const dispatched: string[] = [];
      const database = createPostgresDatabase(postgres.pool);
      const es = createEventSourcingFramework({
        database,
        eventSerializer: counterEventSerializer,
        saga: {
          sagas: [orderSaga()],
          sagaStore: createPostgresSagaStore(database, orderSagaStateSerializer),
          commandDispatcher: {
            dispatch: async (command) => {
              dispatched.push(command.type);
            },
          },
          commandSerializer: orderSagaCommandSerializer,
        },
      });

      expect(es.sagaCommandWorker).toBeDefined();
      const orderPlaced: OrderPlaced = {
        type: 'OrderPlaced',
        orderId: 'order-1',
        customerId: 'customer-1',
        productId: 'product-1',
        quantity: 1,
        totalAmount: 100,
      };
      await es.sagaManager?.handle(orderPlaced);

      expect(dispatched).toEqual(['ReserveInventoryCommand']);
      // コマンドは既定の PostgreSQL のコマンドストアに保存され、配送済みになる
      const { rows } = await postgres.pool.query(
        'SELECT command_type, status FROM saga_pending_commands',
      );
      expect(rows).toEqual([{ command_type: 'ReserveInventoryCommand', status: 'PROCESSED' }]);
    });

    it('commandSerializer が無ければ at-least-once 配送を配線しない', () => {
      const es = framework({
        saga: { sagas: [orderSaga()], sagaStore: createInMemorySagaStore() },
      });

      expect(es.sagaManager).toBeDefined();
      expect(es.sagaCommandWorker).toBeUndefined();
    });

    it('Saga が無ければ構築時に例外を投げる', () => {
      expect(() =>
        framework({ saga: { sagas: [], sagaStore: createInMemorySagaStore() } }),
      ).toThrow('At least one saga must be configured');
    });
  });

  describe('ライフサイクル start()/stop()', () => {
    it('start() が設定済みコンポーネントを起動し stop() で停止する', async () => {
      const es = framework({
        eventStore: (components) => createInMemoryEventStore(components.eventSerializer),
        projection: {
          checkpoint: createInMemoryProjectionCheckpoint(),
          projectors: [noOpProjector('p1'), noOpProjector('p2')],
        },
        outboxStore: createInMemoryOutboxStore(),
        eventPublisher: createRecordingEventPublisher(),
        snapshotStore: () => createInMemorySnapshotStore(),
        snapshotWorker: {
          requestStore: createInMemorySnapshotRequestStore(),
          handlers: [recordingSnapshotHandler()],
        },
        saga: {
          sagas: [orderSaga()],
          sagaStore: createInMemorySagaStore(),
          commandDispatcher: { dispatch: async () => {} },
          commandSerializer: orderSagaCommandSerializer,
        },
      });

      es.start();
      expect(
        (await es.projectionManager?.getProjectionStatus())?.every((status) => status.isTracking),
      ).toBe(true);
      expect(es.outboxRelay?.isRunning).toBe(true);
      expect(es.snapshotWorker?.isRunning).toBe(true);
      expect(es.sagaCommandWorker?.isRunning).toBe(true);

      await es.stop();
      expect(
        (await es.projectionManager?.getProjectionStatus())?.some((status) => status.isTracking),
      ).toBe(false);
      expect(es.outboxRelay?.isRunning).toBe(false);
      expect(es.snapshotWorker?.isRunning).toBe(false);
      expect(es.sagaCommandWorker?.isRunning).toBe(false);
    });

    it('二重 start() は例外', async () => {
      const es = framework();

      es.start();
      expect(() => es.start()).toThrow('EventSourcingFramework is already started');
      await es.stop();
    });

    it('stop() 後に再 start() できる', async () => {
      const es = framework({
        projection: {
          checkpoint: createInMemoryProjectionCheckpoint(),
          projectors: [noOpProjector('p1')],
        },
      });

      es.start();
      await es.stop();
      expect(() => es.start()).not.toThrow();
      expect((await es.projectionManager?.getProjectionStatus())?.[0]?.isTracking).toBe(true);
      await es.stop();
    });
  });
});
