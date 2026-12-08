# Saga とプロジェクション

## プロジェクション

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

## Saga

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

## ワーカーの停止

`createOutboxRelay` / `createEventConsumer` / `createProjectionManager` / `createSagaManager` / `createSagaCommandWorker` / `createSnapshotWorker` は `signal`(`AbortSignal`)を受け取れます。中断するとワーカーが止まります。`stop()` は外部の signal を中断せず、処理中の作業の完了を待ちます。

```ts
const controller = new AbortController();
const relay = createOutboxRelay({ outboxStore, eventPublisher, signal: controller.signal });
relay.start();
process.on('SIGTERM', () => controller.abort());
```
