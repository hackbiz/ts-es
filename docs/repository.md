# リポジトリ

イベントソーシング集約のリポジトリは、用途に応じて 3 種類から選びます。どれも集約の定義(`defineAggregate`)をそのまま渡すだけで動きます。集約の状態は `id` を持つ必要があります。

## createEventSourcedRepository

```ts
import { createEventSourcedRepository } from '@ts-es/core';

const diaries = createEventSourcedRepository({ eventStore, serializer, aggregate: Diary });

await either((raise) => diaries.findById(raise, diaryId)); // Result<EventStoreError, Diary | undefined>
await either((raise) => diaries.exists(raise, diaryId));
```

- 保存済みイベントのデシリアライズに 1 件でも失敗すると `DeserializationError` を raise します(不完全な履歴から誤った状態を復元しません)
- 独自のメソッドは、返したオブジェクトに足して組み立てます:

```ts
const repository = createEventSourcedRepository({ eventStore, serializer, aggregate: EmailRegistration });
const emailRegistrations = {
  ...repository,
  findByEmail: (raise: Raise<EventStoreError>, email: Email) =>
    repository.findById(raise, EmailRegistrationId.fromEmail(email)),
};
```

- 集約の保存はリポジトリではなく、コマンドバスのイベントのディスパッチ(`createEventDispatchMiddleware` / `framework.commandBus`)か `dispatchAwe(raise, eventDispatcher, awe)` で行います

## createTimeTravelRepository

`findById` / `exists` に加えて、過去の時点の状態を復元します。正確さのため、スナップショットは使わずに先頭からイベントを適用します。

```ts
import { createTimeTravelRepository } from '@ts-es/core';

const users = createTimeTravelRepository({ eventStore, serializer, aggregate: User });
await either((raise) => users.findByIdAt(raise, userId, new Date('2026-01-01T00:00:00Z')));
await either((raise) => users.findByIdAtVersion(raise, userId, 3));
```

## createSnapshotAwareRepository(スナップショット)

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
