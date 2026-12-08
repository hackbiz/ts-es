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
| `@ts-es/kafka` | Kafka 統合 |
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

### PostgreSQL

`@ts-es/postgres` はイベントストアとコマンド冪等性ストアの PostgreSQL 実装です。DB クライアントは [node-postgres](https://node-postgres.com/)(`pg`、peer dependency)を使います。

```ts
import { Pool } from 'pg';
import {
  createPostgresCommandIdempotencyStore,
  createPostgresDatabase,
  createPostgresEventStore,
} from '@ts-es/postgres';

const database = createPostgresDatabase(new Pool({ connectionString: process.env.DATABASE_URL }));
const eventStore = createPostgresEventStore(database, serializer);
const idempotencyStore = createPostgresCommandIdempotencyStore(database);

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
- スキーマは同梱のマイグレーション SQL `@ts-es/postgres/migrations/V1__es_baseline.sql`(Flyway の命名規約)を、マイグレーションツールや `psql` で適用して作ります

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
- インメモリ実装: `createInMemoryEventStore(serializer)` / `createInMemoryCommandIdempotencyStore()` / `createInMemoryEventSubscriber()`(`send` でメッセージを注入)/ `createRecordingEventPublisher()`(`published` に記録)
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
