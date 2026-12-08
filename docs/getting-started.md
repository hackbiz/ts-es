# Getting Started

README の [Getting Started](../README.md#getting-started) は 1 ファイルで動く最小構成です。ここでは、実際のアプリケーションと同じ層構成で組み立てる手順を、サンプルアプリ([`examples/sample-app`](../examples/sample-app))のコードで説明します。

## 1. インストール

```sh
npm install @ts-es/core @ts-es/postgres pg zod
npm install -D @ts-es/testing
```

- Node.js 26 以上、ESM のみです。TypeScript では `strict`(推奨: `exactOptionalPropertyTypes` / `noUncheckedIndexedAccess`)を有効にしてください
- イベントのスキーマは Standard Schema 準拠なら何でもかまいません(この手順では zod を使います)
- Kafka を使う場合は `@ts-es/kafka`、OpenTelemetry で計測する場合は `@ts-es/otel` と `@opentelemetry/api` を追加します

## 2. 集約 ID と値オブジェクト

```ts
// domain/model/user/values.ts
import { type AggregateId, defineAggregateId, stringValue, type Value } from '@ts-es/core';

export const UserId = defineAggregateId('UserId');
export type UserId = AggregateId<'UserId'>;

export const Email = stringValue('Email', {
  pattern: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,6}',
});
export type Email = Value<'Email', string>;

export const UserName = stringValue('UserName', { minLength: 1, maxLength: 50 });
export type UserName = Value<'UserName', string>;
```

> 詳細: [集約・イベント・値オブジェクト](domain-modeling.md)

## 3. ドメインイベント

```ts
// domain/model/user/events.ts
import { defineEvent, type EventOf } from '@ts-es/core';
import { z } from 'zod';

const userId = z.string().transform(UserId.unsafeFrom);
const email = z.string().transform(Email.unsafeFrom);
const name = z.string().transform(UserName.unsafeFrom);

export const UserRegistered = defineEvent({
  type: 'user.registered', // 永続化識別子。定義名を変えても保存済みイベントを読める
  schema: z.object({ userId, email, name }),
});
export type UserRegistered = EventOf<typeof UserRegistered>;

export const UserWithdrawn = defineEvent({ type: 'UserWithdrawn', schema: z.object({ userId, email }) });
export type UserWithdrawn = EventOf<typeof UserWithdrawn>;

export type UserEvent = UserRegistered | UserWithdrawn;
```

## 4. 集約とドメインの振る舞い

```ts
// domain/model/user/user.ts
import { type Aggregate, type Awe, defineAggregate, ensure, type Raise } from '@ts-es/core';

type UserState = { readonly id: UserId; readonly email: Email; readonly name: UserName; readonly isWithdrawn: boolean };

export const User = defineAggregate({
  type: 'User',
  initial: {
    event: 'user.registered',
    create: (event: UserRegistered): UserState => ({
      id: event.userId,
      email: event.email,
      name: event.name,
      isWithdrawn: false,
    }),
  },
  evolve: (state: UserState, event: UserWithdrawn): UserState => ({ ...state, isWithdrawn: true }),
});
export type User = Aggregate<UserState>;

// ドメインエラーは type タグ付きのオブジェクト
export type UserAlreadyWithdrawn = { readonly type: 'UserAlreadyWithdrawn'; readonly userId: UserId };

export const withdraw = (raise: Raise<UserAlreadyWithdrawn>, user: User): Awe<User, UserEvent> => {
  ensure(raise, !user.isWithdrawn, () => ({ type: 'UserAlreadyWithdrawn', userId: user.id }));
  return User.emit(user, { type: 'UserWithdrawn', userId: user.id, email: user.email });
};
```

集約はイミュータブルで、振る舞いは「集約を受け取り、新しい集約と発行したイベント(`Awe`)を返す」関数です。version はフレームワークが管理します。

## 5. コマンドとハンドラー

```ts
// application/command/user.ts
import { type Awe, type Command, createCommand } from '@ts-es/core';

export type WithdrawUserCommand = Command<'WithdrawUser', Awe<User, UserEvent>> & {
  readonly userId: string;
};
export const withdrawUserCommand = (init: { readonly userId: string }) =>
  createCommand<WithdrawUserCommand>({ type: 'WithdrawUser', ...init });

// application/handler/user.ts
import { type CommandHandler, ensureNotNull, type EventSourcedRepository } from '@ts-es/core';

export const withdrawUserHandler =
  (users: EventSourcedRepository<User, UserId>): CommandHandler<WithdrawUserCommand> =>
  async (raise, command) => {
    const userId = UserId.create(raise, command.userId);
    const user = ensureNotNull(raise, await users.findById(raise, userId), () => ({
      type: 'UserNotFound',
      userId,
    }));
    return withdraw(raise, user); // 返したイベントはコマンドバスが保存する
  };
```

ハンドラーはオーケストレーション(入力の変換・集約の読み込み・ドメインの呼び出し)だけを行います。条件分岐が必要になったら、集約かドメインサービスに移します。

> 詳細: [コマンドバス](command-bus.md) / [リポジトリ](repository.md)

## 6. Read Model の更新

```ts
// application/event-handler/user-read-model-updater.ts
import { eventHandler } from '@ts-es/core';

export const userReadModelUpdater = (database: PostgresDatabase) =>
  eventHandler<UserEvent>(({ on, onEvent }) => {
    on('user.registered', async (_raise, event, envelope) => {
      await database.transaction((tx) =>
        tx.query('INSERT INTO users (id, email, name, created_at) VALUES ($1, $2, $3, $4)', [
          event.userId,
          event.email,
          event.name,
          envelope.occurredAt,
        ]),
      );
    });
    onEvent('UserWithdrawn', async (_raise, event) => {
      await database.transaction((tx) =>
        tx.query('UPDATE users SET is_withdrawn = TRUE WHERE id = $1', [event.userId]),
      );
    });
  });
```

同期ハンドラーはイベントの保存と同じトランザクションで呼ばれます(`database.transaction` は進行中のトランザクションに参加します)。

> 詳細: [メッセージング](messaging.md)

## 7. 配線

```ts
// sample-app.ts
import {
  createEventSourcedRepository,
  createEventSerializer,
} from '@ts-es/core';
import { createEventSourcingFramework, createPostgresDatabase } from '@ts-es/postgres';
import { Pool } from 'pg';

const database = createPostgresDatabase(new Pool({ connectionString: process.env.DATABASE_URL }));
const eventSerializer = createEventSerializer([UserRegistered, UserWithdrawn]);
const framework = createEventSourcingFramework({
  database,
  eventSerializer,
  syncHandlers: [userReadModelUpdater(database)],
});
const users = createEventSourcedRepository({
  eventStore: framework.eventStore,
  serializer: eventSerializer,
  aggregate: User,
});
const commandBus = framework.commandBus((builder) =>
  builder.register('WithdrawUser', withdrawUserHandler(users)),
);

const result = await either((raise: Raise<DomainError>) =>
  commandBus.dispatch(raise, withdrawUserCommand({ userId })),
);
```

スキーマは同梱のマイグレーション SQL(フレームワークのテーブル)と、アプリケーション自身のマイグレーション(Read Model のテーブル)で作ります。

> 詳細: [フレームワークの配線](framework-config.md) / [PostgreSQL とスキーマ管理](postgres.md)

## 8. テスト

```ts
import { aggregateFixture } from '@ts-es/testing';

const { given } = aggregateFixture(User.reconstitute);

it('退会済みのユーザーは退会できない', () => {
  given(registered, { type: 'UserWithdrawn', userId, email })
    .whenCommand((raise, user) => withdraw(raise, user))
    .thenError<UserAlreadyWithdrawn>('UserAlreadyWithdrawn');
});
```

> 詳細: [テスト](testing.md)

## 次のステップ

- [サンプルアプリ](../examples/sample-app) — プロセスマネージャーによる集約をまたぐ一意性の保証、ドメインサービス、Outbox + Kafka
- [Saga とプロジェクション](saga-projection.md) / [イベントバージョニング](versioning.md) / [運用ガイド](operations.md)
