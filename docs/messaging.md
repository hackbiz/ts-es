# メッセージング

イベントの配信は 3 つの経路があります。

| 経路 | 仕組み | 用途 |
|---|---|---|
| 同期ハンドラー(SYNC) | イベントの保存と同じトランザクションで `EventHandler` を呼ぶ | Read Model の更新、プロセスマネージャー |
| Outbox(OUTBOX) | イベントの保存と同じトランザクションで Outbox に書き、Outbox Relay がブローカーへ配信する | 他サービスへの通知 |
| 両方(BOTH) | 上の 2 つ | |

## 同期イベントハンドラー

`eventHandler<E>(({ on, onEvent }) => …)` が、イベントの `type` ごとにハンドラーを登録した `EventHandler` を作ります。

```ts
import { eventHandler } from '@ts-es/core';

const userReadModelUpdater = (database: PostgresDatabase) =>
  eventHandler<UserEvent>(({ on, onEvent }) => {
    on('user.registered', async (raise, event, envelope) => {
      // database.transaction は進行中のトランザクション(イベントの保存)に参加する
      await database.transaction((tx) =>
        tx.query('INSERT INTO users (id, email, name, created_at) VALUES ($1, $2, $3, $4)', [
          event.userId,
          event.email,
          event.name,
          envelope.occurredAt,
        ]),
      );
    });
    onEvent('UserInfoUpdated', async (raise, event) => {
      // …
    });
  });
```

- 登録していない `type` のイベントは無視します。同じ `type` の重複登録は例外です
- ハンドラーが raise すると、イベントの保存ごとロールバックします
- 複雑な条件で処理するハンドラー(プロセスマネージャーなど)は `EventHandler`(`canHandle` / `handle`)を直接実装します。受けたイベントから別の集約のコマンドを実行する場合は `dispatchAwe(raise, dispatcher, awe, asCausationMetadata(envelope))` で、因果関係(correlationId / causationId)を引き継いで保存します

## TransactionalEventDispatcher と Outbox Relay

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
- Relay は lease 方式でエントリをクレームします(PostgreSQL ではクレームをアドバイザリロックで直列化します。配信は並行に行います)。同じ集約のエントリは 1 つのインスタンスだけが処理し、seq 順に配信します
- 配信に失敗したエントリは指数バックオフ(`retryBackoff` から `retryBackoffMax` まで)でリトライし、その間は同じ集約の後続を配信しません(順序の保証)。`maxRetryCount` を超えたエントリは DEAD にして隔離し、同じ集約の後続を解放します(順序が保証されなくなるため警告を出します)。他の集約の配信は止めません
- 処理済みのエントリは `retentionPeriod` を過ぎたら `cleanupInterval` ごとに削除します。設定の時間はミリ秒です

## EventConsumer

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

## Kafka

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
