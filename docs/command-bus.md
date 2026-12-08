# コマンドバス

コマンドは `type` タグ付きのプレーンオブジェクトで、ハンドラーはコマンドを受けて集約とイベント(`Awe`)を返します。ハンドラーはオーケストレーションだけを行い、ビジネスロジックは集約やドメインサービスに置きます。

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

- 未登録のコマンドは `HandlerNotFound` を raise します。同じ `type` の重複登録は構築時に例外です
- コマンドハンドラー・ミドルウェアは `raise: Raise<DomainError>` を第1引数に取り、同期・非同期のどちらで結果を返してもかまいません
- ロギングは `createLoggingCommandBus(bus, logger?)` で、`info(message)` を持つロガー(既定は `console`)に出します
- [フレームワークの配線](framework-config.md) の `framework.commandBus((builder) => …)` を使うと、イベントのディスパッチ・冪等性・計測のミドルウェアをまとめて適用できます(推奨)
