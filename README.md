# ts-es

TypeScript による DDD(ドメイン駆動設計)+ イベントソーシング + CQRS のためのライブラリ。
Kotlin 版 [hackbiz/eventsourcing](https://github.com/hackbiz/eventsourcing) の移植です。

> [!NOTE]
> 現在は開発中です。進捗は [Issues](https://github.com/hackbiz/ts-es/issues) のフェーズ別 issue を参照してください。

## 目指すもの

- **型安全なイベントソーシング** — イミュータブルな集約、判別共用体によるイベントとエラー
- **値としてのエラー** — 例外ではなく `Raise<E>` / `Result<E, A>` による宣言的なエラー処理
- **スキーマ駆動** — コード生成なしで、スキーマからイベント型とシリアライザを導出
- **楽観的排他制御** / **スナップショット** / **イベントバージョニング(アップキャスト)**
- **コマンドバス** / **Outbox パターン** / **Saga** / **Projection**
- **PostgreSQL** / **Kafka** / **OpenTelemetry** 統合
- **テスト支援** — Given-When-Then 形式の集約テストフィクスチャ

## パッケージ構成(予定)

| パッケージ | 内容 |
|---|---|
| `@ts-es/core` | 集約、イベント、コマンドバス、メッセージング、Saga、Projection、各ストアの抽象 |
| `@ts-es/postgres` | PostgreSQL 実装(イベントストア、Outbox、スナップショット、Saga など) |
| `@ts-es/kafka` | Kafka 実装(EventPublisher / EventSubscriber) |
| `@ts-es/otel` | OpenTelemetry によるメトリクスとトレーシング |
| `@ts-es/testing` | インメモリ実装とテストフィクスチャ |
| `examples/sample-app` | サンプルアプリ(SNS サービス) |

## 使い方(開発中)

失敗しうる関数は `raise: Raise<E>` を第1引数に取り、境界で `either` が `Result<E, A>` を返します。イベントのペイロードは [Standard Schema](https://standardschema.dev/) 準拠のスキーマ(zod、Valibot、ArkType など)で定義します。

```ts
import { z } from 'zod';
import {
  type Aggregate,
  type AggregateId,
  andThen,
  createEventSerializer,
  createEventSourcedRepository,
  defineAggregate,
  defineAggregateId,
  defineEvent,
  either,
  ensure,
  type EventOf,
  type Raise,
} from '@ts-es/core';

const CounterId = defineAggregateId('CounterId');
type CounterId = AggregateId<'CounterId'>;
const counterId = z.string().transform((value) => CounterId.unsafeFrom(value));

// type はイベントの判別子であり、永続化識別子でもある
const CounterCreated = defineEvent({ type: 'CounterCreated', schema: z.object({ counterId }) });
type CounterCreated = EventOf<typeof CounterCreated>;
const CounterIncremented = defineEvent({
  type: 'CounterIncremented',
  schema: z.object({ counterId, amount: z.number() }),
});
type CounterIncremented = EventOf<typeof CounterIncremented>;

type CounterState = { readonly id: CounterId; readonly value: number };
type InvalidAmount = { readonly type: 'InvalidAmount'; readonly amount: number };

const Counter = defineAggregate({
  type: 'Counter',
  initial: {
    event: 'CounterCreated',
    create: (event: CounterCreated): CounterState => ({ id: event.counterId, value: 0 }),
  },
  evolve: (state: CounterState, event: CounterIncremented): CounterState => ({
    ...state,
    value: state.value + event.amount,
  }),
});
type Counter = Aggregate<CounterState>; // 状態 + version

// コマンド: 集約と発行イベントのペア(Awe)を返す
const increment = (raise: Raise<InvalidAmount>, counter: Counter, amount: number) => {
  ensure(raise, amount > 0, () => ({ type: 'InvalidAmount', amount }));
  return Counter.emit(counter, { type: 'CounterIncremented', counterId: counter.id, amount });
};

const id = CounterId.generate();
const result = either((raise: Raise<InvalidAmount>) =>
  andThen(Counter.create({ type: 'CounterCreated', counterId: id }), (counter) =>
    increment(raise, counter, 5),
  ),
);
// => { ok: true, value: { aggregateType: 'Counter', aggregate: { id, value: 5, version: 2 }, events: [...] } }

// 保存済みイベントからの再構築(eventStore は EventStore の実装)
const serializer = createEventSerializer([CounterCreated, CounterIncremented]);
const repository = createEventSourcedRepository({ eventStore, serializer, aggregate: Counter });
const found = await either((raise) => repository.findById(raise, id));
// => Result<EventStoreError, Counter | undefined>
```

### コマンドバス

コマンドは `type` タグ付きのオブジェクトで、結果の型(`Awe`)を型引数に持ちます。`dispatch` の戻り値の型はコマンドの型から推論されます。

```ts
import {
  type AggregateNotFound,
  type Awe,
  type Command,
  type CommandHandler,
  createCommand,
  createEventDispatchMiddleware,
  createIdempotencyMiddleware,
  type DomainError,
  ensureNotNull,
  simpleCommandBusBuilder,
  withMiddleware,
} from '@ts-es/core';

type CounterEvent = CounterCreated | CounterIncremented;
type IncrementCounter = Command<'IncrementCounter', Awe<Counter, CounterEvent>> & {
  readonly counterId: CounterId;
  readonly amount: number;
};

const incrementCounterHandler: CommandHandler<IncrementCounter> = async (raise, command) => {
  const counter = ensureNotNull(
    raise,
    await repository.findById(raise, command.counterId),
    (): AggregateNotFound => ({
      type: 'AggregateNotFound',
      aggregateId: command.counterId,
      aggregateType: Counter.type,
    }),
  );
  return increment(raise, counter, command.amount);
};

// ミドルウェアは先頭から順に実行される。EventDispatchMiddleware は返されたイベントを自動でディスパッチする
const commandBus = withMiddleware(
  simpleCommandBusBuilder().register('IncrementCounter', incrementCounterHandler).build(),
  createIdempotencyMiddleware(idempotencyStore),
  createEventDispatchMiddleware(eventDispatcher),
);

const command = createCommand<IncrementCounter>({ type: 'IncrementCounter', counterId: id, amount: 5 });
const dispatched = await either((raise: Raise<DomainError>) => commandBus.dispatch(raise, command));
// => Result<DomainError, Awe<Counter, CounterEvent>>
```

- `createCommand` は commandId(UUIDv7)と metadata を補います。冪等性チェックを効かせる場合は、再送時に同じ `commandId` を渡してください
- 同期イベントハンドラーは `eventHandler<CounterEvent>(({ on, onEvent }) => { onEvent('CounterIncremented', (raise, event) => …) })` で作れます

### イベントバージョニング

保存済みイベントを壊さずにスキーマを進化させる方法は 3 つあります。

| 変更 | 対応 |
|---|---|
| イベントのリネーム | `type` を新しい識別子にし、旧識別子を `aliases` に残す(最初から安定識別子を `type` にしておけば不要) |
| 省略可能なフィールドの追加 | スキーマで省略可能にする(`memo: z.string().optional()`) |
| 必須フィールドの追加 | `defaults` で既定値を与える。保存データから値を導く場合はアップキャスターを使う |

アップキャスターは保存済みのペイロード(JSON)を新しいバージョンへ変換します。シリアライザを `createVersionedEventSerializer` で包むと、新しいイベントは最新の schemaVersion で保存され、古いイベントは読み出し時に一度だけアップキャストされます。

```ts
import {
  createEventSerializer,
  createEventUpcasterChain,
  createVersionedEventSerializer,
  jsonObjectUpcaster,
} from '@ts-es/core';

const chain = createEventUpcasterChain([
  // v1 の { counterId, value } を v2 の { counterId, amount } に変換する。
  // アップキャスターは現在の type で登録する(aliases で保存されたイベントにも適用される)
  jsonObjectUpcaster({
    eventType: 'CounterIncremented',
    fromVersion: 1,
    toVersion: 2,
    upcast: ({ value, ...rest }) => ({ ...rest, amount: value ?? 1 }),
  }),
]);
const serializer = createVersionedEventSerializer(
  createEventSerializer([CounterCreated, CounterIncremented]),
  chain,
);
```

- 文字列で変換する `EventUpcaster`(`{ eventType, fromVersion, toVersion, upcast(oldPayload) }`)も書けます。v1 → v2 → v3 のように連鎖でき、途中のバージョンが欠けていれば読み出し時に例外になります
- 最新バージョンを明示する場合は `createEventUpcasterChain(upcasters, { currentVersions: { CounterCreated: 3 } })` とします

### スナップショット

`createSnapshotAwareRepository` は、スナップショット以降のイベントだけを適用して集約を復元します。スナップショットは保存時に戦略が必要と判定するとリクエストとして記録され、`createSnapshotWorker` が非同期に生成します。

```ts
import {
  createSnapshotAwareRepository,
  createSnapshotWorker,
  eventCountSnapshotStrategy,
} from '@ts-es/core';

const counterRepository = createSnapshotAwareRepository({
  eventStore,
  serializer,
  aggregate: Counter,
  snapshotStore,
  snapshotRequestStore,
  snapshotStrategy: eventCountSnapshotStrategy({ eventCountThreshold: 100 }),
});

// コマンドの結果(Awe)を保存する。期待バージョンは expectedVersion(awe)
await either((raise) => counterRepository.save(raise, awe));

const worker = createSnapshotWorker({ snapshotRequestStore, snapshotStore, handlers: [counterRepository] });
worker.start();
// 終了時(実行中のポーリングの完了を待つ)
await worker.stop();
```

- 戦略は `eventCountSnapshotStrategy({ eventCountThreshold, aggregateTypeOverrides, enabled })` / `alwaysSnapshotStrategy` / `neverSnapshotStrategy`(既定)。独自の戦略は `SnapshotStrategy` を実装します
- スナップショットを読めない場合は警告を出して全イベントから復元します。リクエストの記録に失敗してもイベントの保存は成功します。ログの出力先は `logger`(`warn` / `error` を持つオブジェクト。既定は `console`)で指定します
- タイムトラベル(`findByIdAt` / `findByIdAtVersion`)はスナップショットを使いません
- ワーカーは生成に失敗したリクエストを `maxRetryCount` 回までリトライし、超えたら DEAD にします。設定(`config`)の時間はミリ秒です

### Outbox Relay

`createTransactionalEventDispatcher`(`@ts-es/postgres`)は、イベントの保存と Outbox への書き込みを 1 つのトランザクションで行います。`createOutboxRelay` が Outbox をポーリングして `EventPublisher`(Kafka など)へ配信します。

```ts
import { createAggregateTypeTopicResolver, createOutboxRelay } from '@ts-es/core';
import { createPostgresOutboxStore, createTransactionalEventDispatcher } from '@ts-es/postgres';

const outboxStore = createPostgresOutboxStore(database);
const eventDispatcher = createTransactionalEventDispatcher({
  database,
  eventStore,
  eventSerializer: serializer,
  outboxStore,
  topicResolver: createAggregateTypeTopicResolver(), // Counter → events.counter
  syncHandlers: [counterViewUpdater], // SYNC / BOTH で同じトランザクションの中で呼ぶ
  publishMode: 'BOTH', // 'SYNC'(既定)/ 'OUTBOX' / 'BOTH'
});

const relay = createOutboxRelay({ outboxStore, eventPublisher, config: { pollingInterval: 100 } });
relay.start();
// 終了時(処理中のバッチの完了を待つ)
await relay.stop();
```

- 同期ハンドラーが raise すると、イベントの保存と Outbox への書き込みごとロールバックします。`eventStore` / `outboxStore` は同じ `database` から作ってください
- Relay は lease 方式でエントリをクレームします(PostgreSQL では `FOR UPDATE SKIP LOCKED`)。同じ集約のエントリは 1 つのインスタンスだけが処理し、seq 順に配信します
- 配信に失敗したエントリは指数バックオフ(`retryBackoff` から `retryBackoffMax` まで)でリトライし、その間は同じ集約の後続を配信しません(順序の保証)。`maxRetryCount` を超えたエントリは DEAD にして隔離し、同じ集約の後続を解放します(順序が保証されなくなるため警告を出します)。他の集約の配信は止めません
- 処理済みのエントリは `retentionPeriod` を過ぎたら `cleanupInterval` ごとに削除します。設定の時間はミリ秒です

### EventConsumer

`createEventConsumer` は `EventSubscriber`(Kafka など)の上で、トピックごとのハンドラーを呼びます。

```ts
import { createEventConsumer } from '@ts-es/core';

const consumer = createEventConsumer({
  subscriber,
  config: { groupId: 'notification-service', errorStrategy: 'DEAD_LETTER', dlq: { publisher } },
  eventSerializer: serializer,
});
consumer.onEvent('events.user', async (event, message) => {
  if (event.type === 'UserRegistered') await sendWelcomeMail(event);
});
consumer.start();
// 終了時(購読を閉じ、処理中のメッセージの完了を待つ)
await consumer.stop();
```

- ハンドラーは `addHandler(topics, asyncEventHandler)` / `onMessage(topics, handler)` / `onEvent(topics, handler)` で、開始前に登録します
- 失敗時の戦略は `LOG_AND_CONTINUE`(既定)/ `STOP_ON_ERROR` / `DEAD_LETTER`。`DEAD_LETTER` は `maxDeliveryAttempts` 回まで再試行し、失敗が続いたら `<topic>.dlq` へ退避してコミットします

### プロジェクション

`createProjectionManager` は、イベントストアの全イベントをグローバルポジション順に読んで Projector に渡し、チェックポイントを保存します。

```ts
import { createProjectionManager, defineStoredEventProjector } from '@ts-es/core';
import { createPostgresProjectionCheckpoint } from '@ts-es/postgres';

const counterProjector = defineStoredEventProjector({
  projectorId: 'CounterView',
  handledEventTypes: ['CounterCreated', 'CounterIncremented'],
  project: async (event) => {
    const counterEvent = serializer.deserialize(event.payload, event.eventType, event.schemaVersion);
    // リードモデルを更新する(同じイベントを再び投影しても安全にする)
  },
  reset: async () => {
    // リビルドの前に呼ばれる
  },
});

const projectionManager = createProjectionManager({
  eventStore,
  checkpoint: createPostgresProjectionCheckpoint(database),
  projectors: [counterProjector],
});
await projectionManager.catchUp('CounterView'); // 最新まで一度だけ追いつく
projectionManager.startAllTracking(); // pollingInterval ごとに追跡する
await projectionManager.rebuild('CounterView'); // reset してから最初から投影し直す
await projectionManager.stopAllTracking();
```

- イベントは at-least-once で投影されます(チェックポイントの保存前に失敗すると再投影)
- PostgreSQL のイベントストアは globalPosition を直列に採番するため、並行して append されていても追跡がイベントを読み飛ばすことはありません

### Saga

`defineSaga` で Saga を定義し、`createSagaManager` がイベントを受けて状態遷移とコマンドの発行を行います。

```ts
import {
  createCommandBusSagaCommandDispatcher,
  createSagaCommandDelivery,
  createSagaCommandWorker,
  createSagaManager,
  defineSaga,
  SagaTransition,
} from '@ts-es/core';
import { createPostgresSagaCommandStore, createPostgresSagaStore } from '@ts-es/postgres';

const orderSaga = defineSaga<OrderSagaState, OrderEvent>({
  sagaType: 'OrderSaga',
  handledEventTypes: ['OrderPlaced', 'PaymentCompleted', 'PaymentFailed'],
  timeout: 5 * 60 * 1000,
  shouldStart: (event) => event.type === 'OrderPlaced',
  extractSagaId: (event) => event.orderId,
  createInitialState: (event) => ({ sagaId: event.orderId, status: 'STARTED', currentStep: 'placed', startedAt: new Date(), … }),
  handle: (state, event) => {
    switch (event.type) {
      case 'OrderPlaced':
        return SagaTransition.proceed({ ...state, status: 'IN_PROGRESS' }, [processPayment(state)]);
      case 'PaymentCompleted':
        return SagaTransition.complete({ ...state, status: 'COMPLETED' });
      case 'PaymentFailed':
        return SagaTransition.compensate({ ...state, status: 'COMPENSATING' }, [cancelOrder(state)]);
    }
  },
});

const commandDelivery = createSagaCommandDelivery({
  commandStore: createPostgresSagaCommandStore(database),
  serializer: sagaCommandSerializer,
  dispatcher: createCommandBusSagaCommandDispatcher(commandBus),
});
const sagaManager = createSagaManager({
  sagaStore: createPostgresSagaStore(database, sagaStateSerializer),
  sagas: [orderSaga],
  config: { commandDelivery },
});
await sagaManager.handle(event); // EventHandler や EventConsumer から呼ぶ
sagaManager.startTimeoutProcessing();
const sagaCommandWorker = createSagaCommandWorker({ delivery: commandDelivery });
sagaCommandWorker.start();
```

- 開始イベントが再配信されても、既存の Saga を初期状態で上書きしません。状態の更新は楽観ロックで、並行遷移に負けた遷移は破棄します(イベントは再配信される前提)
- `commandDelivery` を設定すると、状態の更新とコマンドの保存を 1 トランザクションで行い、コミット後に即時ディスパッチを試みます。失敗したコマンドは `createSagaCommandWorker` がリトライし(at-least-once)、`maxRetryCount` を超えたら DEAD にします
- `onTimeout` を省略すると、タイムアウトした Saga は `TIMEOUT` エラーで失敗します
- `createCommandBusSagaCommandDispatcher` は、raise された `DomainError` を `cause` に持つ `Error` に変換し、配送のリトライに乗せます

### ワーカーの停止

`createOutboxRelay` / `createEventConsumer` / `createProjectionManager` / `createSagaManager` / `createSagaCommandWorker` / `createSnapshotWorker` は `signal`(`AbortSignal`)を受け取れます。中断するとワーカーが止まります。`stop()` は外部の signal を中断せず、処理中の作業の完了を待ちます。

```ts
const controller = new AbortController();
const relay = createOutboxRelay({ outboxStore, eventPublisher, signal: controller.signal });
relay.start();
process.on('SIGTERM', () => controller.abort());
```

### PostgreSQL

`@ts-es/postgres` はイベントストア・コマンド冪等性ストア・スナップショットストア・Outbox ストア・プロジェクションのチェックポイント・Saga ストアの PostgreSQL 実装と、トランザクショナルなイベントディスパッチャーです。DB クライアントは [node-postgres](https://node-postgres.com/)(`pg`、peer dependency)を使います。

```ts
import { Pool } from 'pg';
import {
  createPostgresCommandIdempotencyStore,
  createPostgresDatabase,
  createPostgresEventStore,
  createPostgresOutboxStore,
  createPostgresProjectionCheckpoint,
  createPostgresSagaCommandStore,
  createPostgresSagaStore,
  createPostgresSnapshotRequestStore,
  createPostgresSnapshotStore,
} from '@ts-es/postgres';

const database = createPostgresDatabase(new Pool({ connectionString: process.env.DATABASE_URL }));
const eventStore = createPostgresEventStore(database, serializer);
const idempotencyStore = createPostgresCommandIdempotencyStore(database);
// 集約の状態は SnapshotSerializer(serialize / deserialize)でバイト列にして保存する
const snapshotStore = createPostgresSnapshotStore(database, snapshotSerializer);
const snapshotRequestStore = createPostgresSnapshotRequestStore(database);
// Outbox / プロジェクション / Saga(使い方は上の各節を参照)
const outboxStore = createPostgresOutboxStore(database);
const checkpoint = createPostgresProjectionCheckpoint(database);
const sagaStore = createPostgresSagaStore(database, sagaStateSerializer);
const sagaCommandStore = createPostgresSagaCommandStore(database);

// 進行中のトランザクションがあれば、ストアの操作はそれに参加する(reuse-or-create)
await either((raise) =>
  database.transaction(async (tx) => {
    await eventStore.append(raise, id, 'Counter', envelopes, expectedVersion);
    await tx.query('UPDATE counter_view SET value = $2 WHERE id = $1', [id, value]);
  }),
);
```

- トランザクションは `AsyncLocalStorage` で非同期の呼び出し文脈に沿って伝播します。ブロックが例外を投げる(`raise` を含む)とロールバックします。`{ topLevel: true }` で常に新しいトランザクションを、`{ isolationLevel: 'REPEATABLE READ' }` で分離レベルを指定できます
- 同じ集約への同時 append は 1 件だけが成功し、残りは `OptimisticLockError` になります。globalPosition は DB で直列に採番するため、重複もコミット順の逆転も起きません
- Saga ストアの `updateWithCommands` は、同じ `database` から作った Saga コマンドストアと組み合わせると、状態の更新とコマンドの保存を 1 トランザクションで行います
- スキーマは同梱のマイグレーション SQL `@ts-es/postgres/migrations/V1__es_baseline.sql`(Flyway の命名規約)を、マイグレーションツールや `psql` で適用して作ります

### Kafka

`@ts-es/kafka` は `EventPublisher` / `EventSubscriber` の Kafka 実装です。クライアントは [@platformatic/kafka](https://github.com/platformatic/kafka) を使います。Outbox Relay の配信先と EventConsumer の購読元にそのまま渡せます。

```ts
import { createEventConsumer, createOutboxRelay } from '@ts-es/core';
import { createKafkaEventPublisher, createKafkaEventSubscriber, KafkaConfig } from '@ts-es/kafka';

const kafkaConfig = KafkaConfig.create({
  bootstrapServers: 'kafka-1:9092,kafka-2:9092',
  producerConfig: { linger: 5 }, // @platformatic/kafka のプロデューサーのオプション(既定値より優先)
  consumerConfig: { sessionTimeout: 30_000 }, // コンシューマーのオプション
  subscriberBufferCapacity: 256, // 未読のメッセージがこの数に達したらフェッチを止める
});

const publisher = createKafkaEventPublisher(kafkaConfig);
const relay = createOutboxRelay({ outboxStore, eventPublisher: publisher });

const consumer = createEventConsumer({
  subscriber: createKafkaEventSubscriber(kafkaConfig),
  config: {
    groupId: 'notification-service',
    errorStrategy: 'DEAD_LETTER',
    dlq: { publisher, topicResolver: KafkaConfig.dlqTopicFor }, // <topic>.dlq(既定と同じ)
  },
  eventSerializer: serializer,
});

relay.start();
consumer.start();
// 終了時
await consumer.stop();
await relay.stop();
await publisher.close();
```

- プロデューサーの既定は acks=all・冪等(idempotent)・リトライ 3 回です。存在しないトピックはブローカーに作らせます(`autocreateTopics: true`)
- オフセットは手動コミットです。`ReceivedMessage.commit()` はコミットの完了で解決し、失敗は例外で伝えます。コミット済みオフセットが無いパーティションは `consumerConfig.fallbackMode`(既定は `'earliest'`)から読みます
- バックプレッシャ: 下流が遅く未読のメッセージが `subscriberBufferCapacity` に達すると、ブローカーからのフェッチを止め、読まれたら再開します。heartbeat は続くため、グループから追放されません
- リバランスでパーティションが他のインスタンスに移ると、引き継ぎ先がコミット済みオフセットの次から再配信します(at-least-once。重複はあり得ます)
- 購読は反復を途中で終える(`break`)か `subscriber.close()` で止まり、コンシューマーはグループを抜けます

### フレームワークの配線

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

### 可観測性(OpenTelemetry)

`@ts-es/otel` は OpenTelemetry のメトリクスとトレーシングでフレームワークを計測します。`@opentelemetry/api` は peer dependency です(SDK の初期化は利用者が行います)。

```ts
import { metrics, trace } from '@opentelemetry/api';
import { otelMetrics, otelTracing } from '@ts-es/otel';

const framework = createEventSourcingFramework({
  database,
  eventSerializer: serializer,
  metrics: otelMetrics({
    meterProvider: metrics.getMeterProvider(),
    prefix: 'eventsourcing', // 既定
    tags: { app: 'my-service' }, // すべてのメトリクスに付ける属性
    enableSnapshotStoreMetrics: false, // 計測ごとに無効にできる(既定はすべて有効)
  }),
  tracing: otelTracing({ tracerProvider: trace.getTracerProvider() }),
});
```

| メトリクス | 種類 | 属性 |
|---|---|---|
| `{prefix}.events.appended` / `{prefix}.events.appended.batch_size` | Counter / Histogram | `aggregate_type` |
| `{prefix}.eventstore.append.duration` | Histogram(秒) | `aggregate_type`, `outcome` |
| `{prefix}.eventstore.optimistic_lock.failures` | Counter | `aggregate_type` |
| `{prefix}.eventstore.load.duration` / `.load.event_count` / `.find_all.duration` / `.find_all.event_count` | Histogram | - |
| `{prefix}.command.dispatched` / `{prefix}.command.duration` / `{prefix}.command.failed` | Counter / Histogram(秒) / Counter | `command`(コマンドの `type`)、`outcome` / `error_type` |
| `{prefix}.snapshot.created` / `.hit` / `.miss` | Counter | `aggregate_type` |
| `{prefix}.outbox.process.duration` / `{prefix}.outbox.events.published` | Histogram(秒) / Counter | - |
| `{prefix}.projection.position` / `{prefix}.projection.lag` | ObservableGauge | `projector` |
| `{prefix}.saga.handle.duration` / `{prefix}.saga.events.processed` | Histogram(秒) / Counter | `event_type`, `outcome` |

| スパン | 属性 |
|---|---|
| `EventStore.append` | `aggregate_id`, `aggregate_type`, `event_count`, `expected_version`, `correlation_id`, `causation_id` |
| `EventStore.findByAggregateId` / `EventStore.findAll` | `aggregate_id`, `from_version` / `from_position`, `limit`、`event_count` |
| `CommandBus.dispatch {type}` | `command`, `command_id`, `correlation_id` |
| `SagaManager.handle` | `event_type`, `aggregate_id`, `correlation_id`, `causation_id` |

- スパンは非同期境界をまたいでアクティブなまま伝播します(Node では SDK が登録する `AsyncLocalStorageContextManager` が必要です)。コマンドのスパンの中で保存したイベントのスパンは、コマンドのスパンの子になります
- raise されたエラーはスパンのエラーにせず、`raised=true` 属性を付けます。例外はエラーとして記録します
- Saga の計測はフレームワークが自動では配線しません。`createSagaManager` で作った SagaManager を包む同期ハンドラーとして登録します: `syncHandlers: [createTracedSagaEventHandler(sagaManager, createTracingHelper({ tracerProvider })), createMetricsSagaEventHandler(sagaManager, { meter, prefix: 'eventsourcing' })]`
- Outbox Relay のメトリクスは、計測で包んだ Relay の `processOnce()` を呼んだときに記録されます(移植元と同じく、`start()` のバックグラウンドのポーリングは計測しません)
- デコレータは個別にも使えます: `createInstrumentedEventStore` / `createInstrumentedSnapshotStore` / `createInstrumentedOutboxRelay` / `createMetricsCommandBusMiddleware` / `registerProjectionMetrics` / `createTracedEventStore` / `createTracingCommandBusMiddleware`

### テスト

`@ts-es/testing` の `aggregateFixture` で、集約のコマンドを Given-When-Then 形式で検証できます。検証の失敗は `node:assert` の `AssertionError` で通知するため、テストランナーを問いません。

```ts
import { aggregateFixture } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';

const { given, givenNothing } = aggregateFixture(Counter.reconstitute);

describe('increment', () => {
  it('CounterIncremented を発行する', () => {
    given({ type: 'CounterCreated', counterId: id })
      .whenCommand((raise, counter) => increment(raise, counter, 5))
      .thenEvents(({ single }) => {
        single('CounterIncremented', (event) => expect(event.amount).toBe(5));
      })
      .thenState((counter) => expect(counter.value).toBe(5));
  });

  it('0 以下の値では InvalidAmount で失敗する', () => {
    given({ type: 'CounterCreated', counterId: id })
      .whenCommand((raise, counter) => increment(raise, counter, 0))
      .thenError<InvalidAmount>('InvalidAmount', (error) => expect(error.amount).toBe(0));
  });

  it('集約を生成する', () => {
    givenNothing()
      .whenCreate(() => Counter.create({ type: 'CounterCreated', counterId: id }))
      .thenState((counter) => expect(counter.version).toBe(1));
  });
});
```

- `thenEvents` のスコープには `single` / `event(index, type)` / `hasSize` / `hasTypes` / `isEmpty` / `events` があります。イベントとエラーは `type` で判定します
- コマンドが期待と異なる結果になった場合、エラー・集約・イベントの内容を失敗メッセージに表示します
- インメモリ実装: `createInMemoryEventStore(serializer)` / `createInMemoryCommandIdempotencyStore()` / `createInMemorySnapshotStore()` / `createInMemorySnapshotRequestStore()` / `createInMemoryOutboxStore()` / `createInMemoryProjectionCheckpoint()` / `createInMemorySagaStore()` / `createInMemorySagaCommandStore()` / `createInMemoryEventSubscriber()`(`send` でメッセージを注入)/ `createRecordingEventPublisher()`(`published` に記録)
- Testcontainers を使う統合テストは `describe.runIf(await dockerTestsEnabled())(…)` で、Docker の無いローカル環境ではスキップできます(`CI=true` では常に実行)。`testcontainers` は optional な peer dependency です

### その他

- 値オブジェクトは `stringValue('Title', { minLength: 1, maxLength: 100 })` / `value('Money', { validate })` で定義します
- `raise` はシグナルを throw して処理を中断します。`either` のブロック内で `try/catch` を使う場合、自分が扱わない例外は再 throw してください。シグナルを握りつぶしてブロックが正常終了すると、`either` は誤用として例外を投げます

## 開発

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm build && pnpm test
```

## Kotlin 版との違い

- KSP によるコード生成は移植せず、スキーマ駆動の API で置き換えます
- CDC(Debezium)、SQLite、iOS ターゲットは対象外です
- DB スキーマと JSON ペイロード形式は Kotlin 版に揃えますが、相互運用は保証しません

## 要件

- Node.js 26 以上
- pnpm

## ライセンス

MIT License
