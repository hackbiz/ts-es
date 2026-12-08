# テスト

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

- 統合テストの例: `examples/sample-app/test/integration/`(PostgreSQL + Kafka)、`packages/postgres/test/multi-instance-event-store.test.ts`(2 インスタンスからの並行 append と PostgreSQL の一時停止)、`packages/postgres/test/saga-duplicate-delivery.test.ts`(Saga の開始イベントの二重配信)、`packages/kafka/test/outbox-kafka.test.ts`(Outbox Relay の二重起動と Kafka の一時停止)
