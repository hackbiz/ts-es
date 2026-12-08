# ts-es

TypeScript による DDD(ドメイン駆動設計)+ イベントソーシング + CQRS のためのライブラリ。
Kotlin 版 [hackbiz/eventsourcing](https://github.com/hackbiz/eventsourcing) の移植です。

## 特徴

- **型安全なイベントソーシング** — イミュータブルな集約、判別共用体によるイベントとエラー
- **値としてのエラー** — 例外ではなく `Raise<E>` / `Result<E, A>` による宣言的なエラー処理
- **スキーマ駆動** — コード生成なしで、[Standard Schema](https://standardschema.dev/) 準拠のスキーマ(zod、Valibot、ArkType など)からイベント型とシリアライザを導出
- **楽観的排他制御** / **スナップショット** / **イベントバージョニング(アップキャスト)**
- **コマンドバス** / **Outbox パターン** / **Saga** / **Projection**
- **PostgreSQL** / **Kafka** / **OpenTelemetry** 統合
- **テスト支援** — Given-When-Then 形式の集約テストフィクスチャとインメモリ実装

## 要件

- Node.js 26 以上(ESM のみ)
- PostgreSQL(イベントストアなどの永続化)

## インストール

<!-- getting-started:install -->
```sh
npm install @ts-es/core @ts-es/postgres pg zod
```

## Getting Started

イベントストアに PostgreSQL を使う最小構成です。口座を開設して入金し、保存済みのイベントから口座を復元します。

### 1. PostgreSQL を起動してスキーマを作る

`@ts-es/postgres` に同梱のマイグレーション SQL を適用します。

<!-- getting-started:database -->
```sh
docker run -d --name ts-es-postgres -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:19-alpine
docker exec -i ts-es-postgres sh -c 'until pg_isready -h localhost -U postgres -q; do sleep 1; done; psql -h localhost -U postgres -v ON_ERROR_STOP=1' < node_modules/@ts-es/postgres/migrations/V1__es_baseline.sql
```

### 2. `main.ts` を書く

<!-- getting-started:main.ts -->
```ts
import {
  type Aggregate,
  type AggregateId,
  type AggregateNotFound,
  type Awe,
  type Command,
  type CommandHandler,
  createCommand,
  createEventSerializer,
  createEventSourcedRepository,
  type DomainError,
  defineAggregate,
  defineAggregateId,
  defineEvent,
  type EventOf,
  either,
  ensure,
  ensureNotNull,
  type Raise,
} from '@ts-es/core';
import { createEventSourcingFramework, createPostgresDatabase } from '@ts-es/postgres';
import { Pool } from 'pg';
import { z } from 'zod';

// 1. 集約ID とイベント(イベントの type は判別子であり、永続化識別子でもある)
const AccountId = defineAggregateId('AccountId');
type AccountId = AggregateId<'AccountId'>;
const accountId = z.string().transform(AccountId.unsafeFrom);

const AccountOpened = defineEvent({
  type: 'AccountOpened',
  schema: z.object({ accountId, owner: z.string() }),
});
type AccountOpened = EventOf<typeof AccountOpened>;
const MoneyDeposited = defineEvent({
  type: 'MoneyDeposited',
  schema: z.object({ accountId, amount: z.number() }),
});
type MoneyDeposited = EventOf<typeof MoneyDeposited>;
type AccountEvent = AccountOpened | MoneyDeposited;

// 2. 集約: 初期化イベントから状態を作り、以降のイベントを適用する(version はフレームワークが管理する)
type AccountState = { readonly id: AccountId; readonly owner: string; readonly balance: number };
const Account = defineAggregate({
  type: 'Account',
  initial: {
    event: 'AccountOpened',
    create: (event: AccountOpened): AccountState => ({
      id: event.accountId,
      owner: event.owner,
      balance: 0,
    }),
  },
  evolve: (state: AccountState, event: MoneyDeposited): AccountState => ({
    ...state,
    balance: state.balance + event.amount,
  }),
});
type Account = Aggregate<AccountState>;

// 3. ドメインの振る舞い: 失敗は例外ではなく raise で返す
type InvalidAmount = { readonly type: 'InvalidAmount'; readonly amount: number };
const deposit = (
  raise: Raise<InvalidAmount>,
  account: Account,
  amount: number,
): Awe<Account, AccountEvent> => {
  ensure(raise, amount > 0, () => ({ type: 'InvalidAmount', amount }));
  return Account.emit(account, { type: 'MoneyDeposited', accountId: account.id, amount });
};

// 4. 配線: PostgreSQL のイベントストアとコマンドバス
const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres',
});
const framework = createEventSourcingFramework({
  database: createPostgresDatabase(pool),
  eventSerializer: createEventSerializer([AccountOpened, MoneyDeposited]),
});
const accounts = createEventSourcedRepository({
  eventStore: framework.eventStore,
  serializer: framework.eventSerializer,
  aggregate: Account,
});

// 5. コマンドとハンドラー。ハンドラーが返したイベントはコマンドバスが保存する
type OpenAccount = Command<'OpenAccount', Awe<Account, AccountEvent>> & {
  readonly owner: string;
};
type Deposit = Command<'Deposit', Awe<Account, AccountEvent>> & {
  readonly accountId: AccountId;
  readonly amount: number;
};

const openAccount: CommandHandler<OpenAccount> = (_raise, command) =>
  Account.create({ type: 'AccountOpened', accountId: AccountId.generate(), owner: command.owner });

const depositMoney: CommandHandler<Deposit> = async (raise, command) => {
  const account = ensureNotNull(
    raise,
    await accounts.findById(raise, command.accountId),
    (): AggregateNotFound => ({
      type: 'AggregateNotFound',
      aggregateId: command.accountId,
      aggregateType: Account.type,
    }),
  );
  return deposit(raise, account, command.amount);
};

const commandBus = framework.commandBus((builder) =>
  builder.register('OpenAccount', openAccount).register('Deposit', depositMoney),
);

// 6. 実行: either が Result({ ok: true, value } | { ok: false, error })を返す
const opened = await either((raise: Raise<DomainError>) =>
  commandBus.dispatch(raise, createCommand<OpenAccount>({ type: 'OpenAccount', owner: 'Alice' })),
);
if (opened.ok) {
  const id = opened.value.aggregate.id;
  const deposited = await either(async (raise: Raise<DomainError>) => {
    await commandBus.dispatch(
      raise,
      createCommand<Deposit>({ type: 'Deposit', accountId: id, amount: 100 }),
    );
    return accounts.findById(raise, id);
  });
  console.log(deposited);
  // => { ok: true, value: { id: '…', owner: 'Alice', balance: 100, version: 2 } }

  const rejected = await either((raise: Raise<DomainError>) =>
    commandBus.dispatch(
      raise,
      createCommand<Deposit>({ type: 'Deposit', accountId: id, amount: -1 }),
    ),
  );
  console.log(rejected);
  // => { ok: false, error: { type: 'InvalidAmount', amount: -1 } }
}

await pool.end();
```

### 3. 実行する

```sh
node main.ts
```

```
{
  ok: true,
  value: {
    id: '01a25679-b00b-7ffd-87d2-cd6215324e9c',
    owner: 'Alice',
    balance: 100,
    version: 2
  }
}
{ ok: false, error: { type: 'InvalidAmount', amount: -1 } }
```

接続先は環境変数 `DATABASE_URL` で変えられます。この手順は [`examples/getting-started`](examples/getting-started) にあり、CI で README のとおりに動くことを検証しています。

## パッケージ

| パッケージ | 内容 |
|---|---|
| [`@ts-es/core`](packages/core) | 集約、イベント、コマンドバス、メッセージング、Saga、Projection、各ストアの抽象 |
| [`@ts-es/postgres`](packages/postgres) | PostgreSQL 実装(イベントストア、Outbox、スナップショット、Saga など)とフレームワークの配線 |
| [`@ts-es/kafka`](packages/kafka) | Kafka 実装(EventPublisher / EventSubscriber) |
| [`@ts-es/otel`](packages/otel) | OpenTelemetry によるメトリクスとトレーシング |
| [`@ts-es/testing`](packages/testing) | テストフィクスチャとインメモリ実装 |

## ドキュメント

| ドキュメント | 内容 |
|---|---|
| [Getting Started](docs/getting-started.md) | 層構成に沿ったアプリケーションの組み立て方 |
| [集約・イベント・値オブジェクト](docs/domain-modeling.md) | エラー処理(Raise / Result)、集約 ID、値オブジェクト、イベント、集約 |
| [リポジトリ](docs/repository.md) | リポジトリ、タイムトラベル、スナップショット |
| [コマンドバス](docs/command-bus.md) | コマンド、ハンドラー、ミドルウェア、冪等性 |
| [メッセージング](docs/messaging.md) | 同期イベントハンドラー、Outbox Relay、EventConsumer、Kafka |
| [Saga とプロジェクション](docs/saga-projection.md) | Saga、プロジェクション、ワーカーの停止 |
| [イベントバージョニング](docs/versioning.md) | リネーム、フィールドの追加、アップキャスト |
| [PostgreSQL とスキーマ管理](docs/postgres.md) | ストア、トランザクション、マイグレーション |
| [フレームワークの配線](docs/framework-config.md) | `createEventSourcingFramework` の最小構成からフル構成まで |
| [可観測性](docs/observability.md) | OpenTelemetry のメトリクスとトレーシング |
| [テスト](docs/testing.md) | Given-When-Then のフィクスチャ、インメモリ実装、統合テスト |
| [運用ガイド](docs/operations.md) | 配信保証、デプロイの構成、障害からの復旧 |
| [リリース手順](docs/release-guide.md) | npm への公開 |

## サンプルアプリ

[`examples/sample-app`](examples/sample-app) は SNS サービス(ユーザー・友達申請・日記)のサンプルです。プロセスマネージャーによる集約をまたぐメールアドレスの一意性の保証、ドメインサービス、Read Model、Outbox + Kafka を含みます。

## 開発

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm build && pnpm test
```

Testcontainers を使う統合テストは Docker が必要です(Docker が無い環境ではスキップします。`CI=true` では常に実行します)。

## Kotlin 版との違い

- KSP によるコード生成は移植せず、スキーマ駆動の API で置き換えます
- CDC(Debezium)、SQLite、iOS ターゲットは対象外です
- DB スキーマと JSON ペイロード形式は Kotlin 版に揃えますが、相互運用は保証しません

## ライセンス

MIT License
