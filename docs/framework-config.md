# フレームワークの配線

## 最小構成

必須は `database` と `eventSerializer` だけです。イベントストアとディスパッチャーは PostgreSQL 実装が使われます。

```ts
import { createEventSourcingFramework, createPostgresDatabase } from '@ts-es/postgres';

const framework = createEventSourcingFramework({
  database: createPostgresDatabase(pool),
  eventSerializer,
});
const commandBus = framework.commandBus((builder) => builder.register('OpenAccount', openAccount));
```

README の [Getting Started](../README.md#getting-started) は、この構成で動く完全な例です。

## フル構成

`@ts-es/postgres` の `createEventSourcingFramework` が、イベントストア・ディスパッチャー・各ワーカー・コマンドバスのミドルウェアをまとめて配線します。必須は `database` と `eventSerializer` だけで、ほかは PostgreSQL 実装が既定で使われます。

```ts
import { createEventSourcingFramework, createPostgresDatabase, createPostgresOutboxStore } from '@ts-es/postgres';

const database = createPostgresDatabase(pool);
const framework = createEventSourcingFramework({
  database,
  eventSerializer: serializer,
  // 以下は省略可能
  snapshotSerializer, // 設定するとスナップショットストア(PostgreSQL)を配線する
  snapshotStrategy: eventCountSnapshotStrategy({ eventCountThreshold: 100 }),
  outboxStore: createPostgresOutboxStore(database),
  eventPublisher: createKafkaEventPublisher(kafkaConfig), // outboxStore と揃うと Outbox Relay を配線する
  publishMode: 'BOTH',
  topicResolver: createAggregateTypeTopicResolver(),
  syncHandlers: [userReadModelUpdater],
  processManagers: [(dispatcher) => userCreationProcessManager(dispatcher)],
  versioning: { upcasters: [userRegisteredV1ToV2], currentVersions: { UserRegistered: 2 } },
  projection: { projectors: [userProjector], config: { batchSize: 200 } },
  saga: {
    sagas: [orderSaga],
    sagaStore: createPostgresSagaStore(database, sagaStateSerializer),
    commandDispatcher: sagaCommandDispatcher,
    commandSerializer: sagaCommandSerializer, // 設定するとコマンドを at-least-once で配送する
  },
  snapshotWorker: { handlers: [userRepository] },
  metrics: otelMetrics({ meterProvider }),
  tracing: otelTracing({ tracerProvider }),
});

// ミドルウェア(tracing → metrics → 冪等性 → イベントのディスパッチ)を適用したコマンドバス
const commandBus = framework.commandBus((builder) =>
  builder.register('RegisterUser', registerUserHandler),
);

framework.start(); // スナップショットワーカー・Outbox Relay・Projection の追跡・Saga のワーカーを起動
// 終了時
await framework.stop();
```

- `framework.commandBus(…)`(または `framework.applyMiddleware(bus)`)を使えば、イベントのディスパッチのミドルウェアの登録忘れ(コマンドは成功するがイベントが保存されない)が起きません。`commandIdempotencyStore` を設定すると冪等性のミドルウェアも組み込みます
- `eventStore` / `snapshotStore` は `(components) => store` のファクトリで差し替えられます(`components.eventSerializer` はバージョニング適用後のもの)。ほかのストア(`projection.checkpoint` / `snapshotWorker.requestStore` / `saga.commandStore` など)はインスタンスを渡します
- 構成要素は構築時にすべて作り、構成の誤り(空の `projectors`、スナップショットストアの無い `snapshotWorker` など)は構築時に例外になります
- 配線した構成要素は `framework.eventStore` / `framework.eventDispatcher` / `framework.projectionManager` / `framework.sagaManager` / `framework.snapshotRequestStore` などで取り出せます
