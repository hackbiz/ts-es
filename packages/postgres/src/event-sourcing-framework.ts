// 移植元:
// - framework-jdbc/src/main/kotlin/com/oghrk/es/config/EventSourcingFramework.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/config/EventSourcingFrameworkBuilder.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/config/FrameworkComponents.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/config/{Versioning,Projection,Saga,SnapshotWorker}ConfigBuilder.kt
// (CDC・Kafka の設定、requiredTables / createSchema、close() は移植しない)
import {
  type CommandBus,
  type CommandBusMiddleware,
  type CommandIdempotencyStore,
  createEventDispatchMiddleware,
  createEventUpcasterChain,
  createIdempotencyMiddleware,
  createOutboxRelay,
  createProjectionManager,
  createSagaCommandDelivery,
  createSagaCommandWorker,
  createSagaManager,
  createSnapshotWorker,
  createVersionedEventSerializer,
  type EventHandler,
  type EventPublisher,
  type EventSerializer,
  type EventStore,
  type EventUpcaster,
  type EventUpcasterChain,
  type Instrumentation,
  type Logger,
  neverSnapshotStrategy,
  type OutboxRelay,
  type OutboxStore,
  type PayloadCodec,
  type ProjectionCheckpoint,
  type ProjectionManager,
  type ProjectionManagerConfig,
  type PublishMode,
  type Saga,
  type SagaCommandDispatcher,
  type SagaCommandSerializer,
  type SagaCommandStore,
  type SagaCommandWorker,
  type SagaCommandWorkerConfig,
  type SagaManager,
  type SagaStore,
  type SimpleCommandBusBuilder,
  type SnapshotHandler,
  type SnapshotRequestStore,
  type SnapshotSerializer,
  type SnapshotStore,
  type SnapshotStrategy,
  type SnapshotWorker,
  type SnapshotWorkerConfig,
  type StoredEventProjector,
  simpleCommandBusBuilder,
  type TopicResolver,
  withMiddleware,
} from '@ts-es/core';
import type { PostgresDatabase } from './database.ts';
import { createPostgresEventStore } from './postgres-event-store.ts';
import { createPostgresProjectionCheckpoint } from './postgres-projection-checkpoint.ts';
import { createPostgresSagaCommandStore } from './postgres-saga-command-store.ts';
import { createPostgresSnapshotRequestStore } from './postgres-snapshot-request-store.ts';
import { createPostgresSnapshotStore } from './postgres-snapshot-store.ts';
import {
  createTransactionalEventDispatcher,
  type TransactionalEventDispatcher,
} from './transactional-event-dispatcher.ts';

/** `eventStore` / `snapshotStore` のファクトリが受け取る構成要素 */
export type FrameworkComponents = {
  readonly database: PostgresDatabase;
  /** イベントシリアライザ。`versioning` を設定するとアップキャスト対応のもの */
  readonly eventSerializer: EventSerializer;
  readonly snapshotSerializer: SnapshotSerializer | undefined;
  readonly upcasterChain: EventUpcasterChain | undefined;
};

/** {@link createEventSourcingFramework} のオプション。`database` と `eventSerializer` のみ必須 */
export type EventSourcingFrameworkOptions = {
  /** アプリケーション全体で共有する PostgresDatabase */
  readonly database: PostgresDatabase;
  readonly eventSerializer: EventSerializer;
  /** イベントストア(既定は `createPostgresEventStore`) */
  readonly eventStore?: (components: FrameworkComponents) => EventStore;
  readonly snapshotSerializer?: SnapshotSerializer;
  /** スナップショットストア(既定は `snapshotSerializer` があれば `createPostgresSnapshotStore`) */
  readonly snapshotStore?: (components: FrameworkComponents) => SnapshotStore;
  /** 既定は `neverSnapshotStrategy` */
  readonly snapshotStrategy?: SnapshotStrategy;
  /** Outbox ストア(OUTBOX / BOTH で必須)。`database` から作ったもの */
  readonly outboxStore?: OutboxStore;
  /** `outboxStore` と揃うと Outbox Relay を配線する(移植元の Kafka 設定の代わり) */
  readonly eventPublisher?: EventPublisher;
  /** 設定するとコマンドバスに冪等性ミドルウェアを組み込む */
  readonly commandIdempotencyStore?: CommandIdempotencyStore;
  /** 既定は SYNC */
  readonly publishMode?: PublishMode;
  /** OUTBOX / BOTH で必須 */
  readonly topicResolver?: TopicResolver;
  /** イベントの保存と同じトランザクションで呼ぶ同期ハンドラー */
  readonly syncHandlers?: readonly EventHandler[];
  /**
   * イベントを受けて新たなイベントを dispatch するハンドラー(プロセスマネージャー)のファクトリ
   *
   * ファクトリにはプロセスマネージャー自身を含まないベースのディスパッチャーが渡される
   * (ハンドラーがディスパッチャーを必要とし、ディスパッチャーの構築にハンドラーが必要という循環を解く)。
   */
  readonly processManagers?: readonly ((
    dispatcher: TransactionalEventDispatcher,
  ) => EventHandler)[];
  /** 設定すると `eventSerializer` を `createVersionedEventSerializer` で包む */
  readonly versioning?: {
    readonly upcasters?: readonly EventUpcaster[];
    readonly currentVersions?: Readonly<Record<string, number>>;
    /** ペイロードのコーデック(`eventSerializer` と同じもの。既定は JSON) */
    readonly codec?: PayloadCodec;
  };
  readonly projection?: {
    /** 1 つ以上必要 */
    readonly projectors: readonly StoredEventProjector[];
    /** 既定は `createPostgresProjectionCheckpoint` */
    readonly checkpoint?: ProjectionCheckpoint;
    readonly config?: Partial<ProjectionManagerConfig>;
  };
  readonly saga?: {
    /** 1 つ以上必要 */
    readonly sagas: readonly Saga[];
    readonly sagaStore: SagaStore;
    readonly commandDispatcher?: SagaCommandDispatcher;
    /** `commandDispatcher` と揃うとコマンドを at-least-once で配送する(コマンドの保存とワーカーを配線する) */
    readonly commandSerializer?: SagaCommandSerializer;
    /** 既定は `createPostgresSagaCommandStore` */
    readonly commandStore?: SagaCommandStore;
    readonly commandWorkerConfig?: Partial<SagaCommandWorkerConfig>;
    /** コマンド配送の最大リトライ回数(超えると DEAD。既定は 5) */
    readonly commandMaxRetryCount?: number;
    /** タイムアウトを確認する間隔(ミリ秒) */
    readonly timeoutCheckInterval?: number;
  };
  /** スナップショットストアが必要(`snapshotStore` または `snapshotSerializer`) */
  readonly snapshotWorker?: {
    /** 1 つ以上必要。`createSnapshotAwareRepository` のリポジトリをそのまま渡せる */
    readonly handlers: readonly SnapshotHandler[];
    /** 既定は `createPostgresSnapshotRequestStore` */
    readonly requestStore?: SnapshotRequestStore;
    readonly config?: Partial<SnapshotWorkerConfig>;
  };
  /** メトリクス(`@ts-es/otel` の `otelMetrics`) */
  readonly metrics?: Instrumentation;
  /** トレーシング(`@ts-es/otel` の `otelTracing`) */
  readonly tracing?: Instrumentation;
  /** ワーカーが握りつぶす失敗のログの出力先(既定は `console`) */
  readonly logger?: Logger;
};

/** {@link createEventSourcingFramework} が返す、配線済みの構成要素 */
export type EventSourcingFramework = {
  /** `versioning` を設定するとアップキャスト対応のもの */
  readonly eventSerializer: EventSerializer;
  readonly upcasterChain: EventUpcasterChain | undefined;
  readonly snapshotSerializer: SnapshotSerializer | undefined;
  readonly eventStore: EventStore;
  readonly snapshotStore: SnapshotStore | undefined;
  readonly snapshotStrategy: SnapshotStrategy;
  readonly outboxStore: OutboxStore | undefined;
  readonly commandIdempotencyStore: CommandIdempotencyStore | undefined;
  readonly eventDispatcher: TransactionalEventDispatcher;
  readonly outboxRelay: OutboxRelay | undefined;
  readonly projectionManager: ProjectionManager | undefined;
  readonly sagaManager: SagaManager | undefined;
  /** Saga コマンドの配送ワーカー(at-least-once 配送を設定したときだけ) */
  readonly sagaCommandWorker: SagaCommandWorker | undefined;
  /** スナップショットリクエストストア。リポジトリとスナップショットワーカーが共有する */
  readonly snapshotRequestStore: SnapshotRequestStore | undefined;
  readonly snapshotWorker: SnapshotWorker | undefined;
  /**
   * 設定済みのバックグラウンドの処理を起動する
   *
   * snapshotWorker → outboxRelay → Projection の追跡 → Saga のタイムアウト監視 → Saga コマンドワーカー の順。
   * 起動中に呼ぶと例外を投げる。
   */
  start(): void;
  /** {@link EventSourcingFramework.start} で起動した処理を逆順に停止する。停止後は再び start できる */
  stop(): Promise<void>;
  /**
   * ミドルウェアを適用したコマンドバスを作る(コマンドバスを作る推奨の経路)
   *
   * イベントのディスパッチのミドルウェアの登録忘れ(コマンドは成功するがイベントが保存されない)を
   * 構造的に防ぐ。
   */
  commandBus(configure: (builder: SimpleCommandBusBuilder) => SimpleCommandBusBuilder): CommandBus;
  /** イベントのディスパッチのミドルウェア。通常は commandBus か applyMiddleware を使う */
  eventDispatchMiddleware(): CommandBusMiddleware;
  /**
   * コマンドバスにミドルウェアを適用して返す
   *
   * 実行順: tracing(最外)→ metrics → 冪等性 → イベントのディスパッチ(最内)。
   * 冪等性はトランザクションを開くイベントのディスパッチの直前に置き、重複の拒否も tracing / metrics で観測する。
   */
  applyMiddleware(commandBus: CommandBus): CommandBus;
};

/**
 * 構成要素を配線したフレームワークを作る
 *
 * ```ts
 * const framework = createEventSourcingFramework({
 *   database: createPostgresDatabase(pool),
 *   eventSerializer: createEventSerializer([UserRegistered]),
 *   syncHandlers: [userReadModelUpdater],
 *   metrics: otelMetrics({ meterProvider }),
 *   tracing: otelTracing({ tracerProvider }),
 * });
 * const commandBus = framework.commandBus((builder) =>
 *   builder.register('RegisterUser', registerUserHandler),
 * );
 * framework.start();
 * ```
 *
 * - 設定済みの構成要素は構築時に作る。構成の誤り(Projector の無い projection、スナップショットストアの
 *   無い snapshotWorker など)は構築時に例外を投げる
 * - イベントストア・スナップショットストア・Outbox Relay は tracing → metrics の順に包む(最外は metrics)
 * - 既定のストアは PostgreSQL 実装で、すべて `database` から作る(トランザクションを共有するため)
 */
export function createEventSourcingFramework(
  options: EventSourcingFrameworkOptions,
): EventSourcingFramework {
  const {
    database,
    snapshotSerializer,
    outboxStore,
    commandIdempotencyStore,
    logger = console,
  } = options;
  const instrumentations = [options.tracing, options.metrics].filter(
    (instrumentation) => instrumentation !== undefined,
  );
  const instrument = <T>(
    value: T,
    hook: (instrumentation: Instrumentation) => ((value: T) => T) | undefined,
  ) =>
    instrumentations.reduce(
      (wrapped, instrumentation) => hook(instrumentation)?.(wrapped) ?? wrapped,
      value,
    );

  // バージョニング
  const upcasterChain =
    options.versioning === undefined
      ? undefined
      : createEventUpcasterChain(options.versioning.upcasters ?? [], {
          ...(options.versioning.currentVersions !== undefined && {
            currentVersions: options.versioning.currentVersions,
          }),
        });
  const eventSerializer =
    upcasterChain === undefined
      ? options.eventSerializer
      : createVersionedEventSerializer(options.eventSerializer, upcasterChain, {
          ...(options.versioning?.codec !== undefined && { codec: options.versioning.codec }),
        });
  const components: FrameworkComponents = {
    database,
    eventSerializer,
    snapshotSerializer,
    upcasterChain,
  };

  // ストア
  const eventStore = instrument(
    options.eventStore?.(components) ?? createPostgresEventStore(database, eventSerializer),
    (instrumentation) => instrumentation.eventStore,
  );
  const baseSnapshotStore =
    options.snapshotStore?.(components) ??
    (snapshotSerializer === undefined
      ? undefined
      : createPostgresSnapshotStore(database, snapshotSerializer));
  const snapshotStore =
    baseSnapshotStore === undefined
      ? undefined
      : instrument(baseSnapshotStore, (instrumentation) => instrumentation.snapshotStore);

  // イベントのディスパッチ
  const baseDispatcher = createTransactionalEventDispatcher({
    database,
    eventStore,
    eventSerializer,
    syncHandlers: options.syncHandlers ?? [],
    publishMode: options.publishMode ?? 'SYNC',
    ...(outboxStore !== undefined && { outboxStore }),
    ...(options.topicResolver !== undefined && { topicResolver: options.topicResolver }),
  });
  const eventDispatcher = (options.processManagers ?? []).reduce(
    (dispatcher, factory) => dispatcher.withHandler(factory(baseDispatcher)),
    baseDispatcher,
  );

  // Outbox Relay
  const outboxRelay =
    outboxStore === undefined || options.eventPublisher === undefined
      ? undefined
      : instrument(
          createOutboxRelay({ outboxStore, eventPublisher: options.eventPublisher, logger }),
          (instrumentation) => instrumentation.outboxRelay,
        );

  // Projection
  const projectionManager = createConfiguredProjectionManager(options, eventStore, logger);
  if (projectionManager !== undefined) {
    for (const instrumentation of instrumentations) {
      instrumentation.projectionManager?.(projectionManager, eventStore);
    }
  }

  // Saga
  const { sagaManager, sagaCommandWorker } = createConfiguredSaga(options, logger);

  // スナップショットワーカー
  const { snapshotRequestStore, snapshotWorker } = createConfiguredSnapshotWorker(
    options,
    snapshotStore,
    logger,
  );

  let started = false;

  const eventDispatchMiddleware = () => createEventDispatchMiddleware(eventDispatcher);

  const applyMiddleware = (commandBus: CommandBus) =>
    withMiddleware(
      commandBus,
      ...instrumentations.flatMap((instrumentation) =>
        instrumentation.commandBusMiddleware === undefined
          ? []
          : [instrumentation.commandBusMiddleware],
      ),
      ...(commandIdempotencyStore === undefined
        ? []
        : [createIdempotencyMiddleware(commandIdempotencyStore)]),
      eventDispatchMiddleware(),
    );

  return {
    eventSerializer,
    upcasterChain,
    snapshotSerializer,
    eventStore,
    snapshotStore,
    snapshotStrategy: options.snapshotStrategy ?? neverSnapshotStrategy,
    outboxStore,
    commandIdempotencyStore,
    eventDispatcher,
    outboxRelay,
    projectionManager,
    sagaManager,
    sagaCommandWorker,
    snapshotRequestStore,
    snapshotWorker,
    start: () => {
      if (started) throw new Error('EventSourcingFramework is already started');
      started = true;
      snapshotWorker?.start();
      outboxRelay?.start();
      projectionManager?.startAllTracking();
      sagaManager?.startTimeoutProcessing();
      sagaCommandWorker?.start();
    },
    stop: async () => {
      started = false;
      await sagaCommandWorker?.stop();
      await sagaManager?.stopTimeoutProcessing();
      await projectionManager?.stopAllTracking();
      await outboxRelay?.stop();
      await snapshotWorker?.stop();
    },
    commandBus: (configure) => applyMiddleware(configure(simpleCommandBusBuilder()).build()),
    eventDispatchMiddleware,
    applyMiddleware,
  };
}

function createConfiguredProjectionManager(
  options: EventSourcingFrameworkOptions,
  eventStore: EventStore,
  logger: Logger,
): ProjectionManager | undefined {
  const { projection } = options;
  if (projection === undefined) return undefined;
  if (projection.projectors.length === 0) {
    throw new Error('At least one projector must be configured');
  }
  return createProjectionManager({
    eventStore,
    checkpoint: projection.checkpoint ?? createPostgresProjectionCheckpoint(options.database),
    projectors: projection.projectors,
    logger,
    ...(projection.config !== undefined && { config: projection.config }),
  });
}

function createConfiguredSaga(
  options: EventSourcingFrameworkOptions,
  logger: Logger,
): {
  readonly sagaManager: SagaManager | undefined;
  readonly sagaCommandWorker: SagaCommandWorker | undefined;
} {
  const { saga } = options;
  if (saga === undefined) return { sagaManager: undefined, sagaCommandWorker: undefined };
  if (saga.sagas.length === 0) throw new Error('At least one saga must be configured');

  const { commandDispatcher, commandSerializer } = saga;
  const commandDelivery =
    commandDispatcher === undefined || commandSerializer === undefined
      ? undefined
      : createSagaCommandDelivery({
          commandStore: saga.commandStore ?? createPostgresSagaCommandStore(options.database),
          serializer: commandSerializer,
          dispatcher: commandDispatcher,
          maxRetryCount: saga.commandMaxRetryCount ?? DEFAULT_SAGA_COMMAND_MAX_RETRY,
          logger,
        });
  return {
    sagaManager: createSagaManager({
      sagaStore: saga.sagaStore,
      sagas: saga.sagas,
      config: {
        commandDispatcher,
        commandDelivery,
        ...(saga.timeoutCheckInterval !== undefined && {
          timeoutCheckInterval: saga.timeoutCheckInterval,
        }),
      },
      logger,
    }),
    sagaCommandWorker:
      commandDelivery === undefined
        ? undefined
        : createSagaCommandWorker({
            delivery: commandDelivery,
            logger,
            ...(saga.commandWorkerConfig !== undefined && { config: saga.commandWorkerConfig }),
          }),
  };
}

/** Saga コマンドの配送の最大リトライ回数の既定値(移植元の SagaConfigBuilder と同じ) */
const DEFAULT_SAGA_COMMAND_MAX_RETRY = 5;

function createConfiguredSnapshotWorker(
  options: EventSourcingFrameworkOptions,
  snapshotStore: SnapshotStore | undefined,
  logger: Logger,
): {
  readonly snapshotRequestStore: SnapshotRequestStore | undefined;
  readonly snapshotWorker: SnapshotWorker | undefined;
} {
  const { snapshotWorker } = options;
  if (snapshotWorker === undefined) {
    return { snapshotRequestStore: undefined, snapshotWorker: undefined };
  }
  if (snapshotWorker.handlers.length === 0) {
    throw new Error('At least one SnapshotHandler must be configured');
  }
  if (snapshotStore === undefined) {
    throw new Error(
      'SnapshotStore is required for SnapshotWorker. Configure snapshotStore or snapshotSerializer.',
    );
  }
  const snapshotRequestStore =
    snapshotWorker.requestStore ?? createPostgresSnapshotRequestStore(options.database);
  return {
    snapshotRequestStore,
    snapshotWorker: createSnapshotWorker({
      snapshotRequestStore,
      snapshotStore,
      handlers: snapshotWorker.handlers,
      logger,
      ...(snapshotWorker.config !== undefined && { config: snapshotWorker.config }),
    }),
  };
}
