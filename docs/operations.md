# 運用ガイド

配信保証・デプロイの構成・障害からの復旧手順です。

## 配信保証

### 前提: at-least-once

配信はすべての経路で **at-least-once** です。イベントは欠落しませんが、同じイベントが複数回配信されることはあります(リトライ・リバランス・Relay の再起動など)。

| 経路 | 保証 | 重複が起きる契機 |
|---|---|---|
| イベントの保存(EventStore) | 楽観ロック + DB の採番で 1 回だけ | — |
| 同期ハンドラー(SYNC) | イベントの保存と同じトランザクション | —(ロールバックで一体) |
| Outbox → ブローカー | at-least-once | 配信の成功後・処理済みにする前の Relay のクラッシュ |
| ブローカー → コンシューマー | at-least-once | 処理の成功後・オフセットのコミット前のクラッシュ、リバランス |
| Saga のコマンドの配送 | at-least-once | 配送の成功後・処理済みにする前のクラッシュ |

### 利用者の責務: 冪等性

- **プロジェクター**: 同じイベントを再び適用しても安全にする。`StoredEvent.globalPosition` をチェックポイントと比べて二重適用を避けるか、UPSERT などの冪等な書き込みにする
- **非同期イベントハンドラー**(通知・外部 API など): eventId で重複を排除するか、二重に実行しても業務上問題ない設計にする
- **コマンド**: `CommandIdempotencyStore`(commandId による重複排除。`createEventSourcingFramework` の `commandIdempotencyStore`)を使える

### 順序の保証

- 同じ集約のイベントは `aggregateVersion` の順に保存され、Outbox も同じ集約の配信が失敗している間は後続を止めて順序を保つ
- 集約をまたぐ全体の順序は `globalPosition`(DB で採番。欠番・逆転なし)
- Kafka ではパーティションキー(既定は aggregateId)の単位でだけ順序が保証される

## デプロイの構成

### 単一インスタンス(最小構成)

`createEventSourcingFramework` の `start()` が、Outbox Relay・スナップショットワーカー・プロジェクションの追跡・Saga のワーカーを起動します。追加の調整は不要です。終了時は `await framework.stop()` で処理中の作業の完了を待ちます。

### 複数インスタンス(水平スケール)

すべての構成要素が複数インスタンスで動く前提です。

- **Outbox Relay**: 集約単位の lease によるクレーム(`claimed_by` / `claimed_until`)で、二重配信を抑えながら分担する。すべてのインスタンスで Relay を起動してよい
- **プロジェクション**: チェックポイントは projectorId 単位。同じ projectorId を複数インスタンスで追跡すると二重適用が増える(冪等なら正しさは保たれる)。スループットが必要なら projector をインスタンスに振り分ける
- **Saga**: 状態は楽観ロック(version)で守られ、開始イベントの重複による二重開始も防ぐ
- **Kafka のコンシューマー**: 同じ groupId でパーティションを分担する。リバランスはクライアントが処理する

Relay だけを別のプロセスで動かす場合は、そのプロセスで `createOutboxRelay({ outboxStore, eventPublisher }).start()` を呼びます。

## 障害からの復旧

### Outbox の DEAD エントリ(配信側の恒久的な失敗)

`maxRetryCount` を超えたエントリは `DEAD` で DB に残ります(ブローカーの長期停止・設定の誤りなど)。原因を取り除いてから、キューに戻します。

```sql
-- DEAD エントリの確認
SELECT id, aggregate_id, event_type, error_message, retry_count
FROM outbox WHERE status = 'DEAD' ORDER BY seq;

-- キューに戻す(Relay が次のポーリングで拾う)
UPDATE outbox
SET status = 'PENDING', retry_count = 0, next_retry_at = NULL,
    claimed_by = NULL, claimed_until = NULL
WHERE status = 'DEAD';
```

### DLQ トピックのメッセージ(消費側の恒久的な失敗)

`errorStrategy: 'DEAD_LETTER'` で退避したメッセージは `<topic>.dlq` に溜まります。診断用のヘッダー(`dlq.error-class` / `dlq.original-topic` など)で原因を調べ、ハンドラーを直してから、DLQ を元のトピックへ流し直すコンシューマーを一時的に動かします。

```ts
const replay = createEventConsumer({ subscriber, config: { groupId: 'dlq-replay' } });
replay.onMessage('events.user.dlq', async (message) => {
  const { 'dlq.original-topic': originalTopic = 'events.user', ...headers } = message.headers;
  await publisher.publish(
    originalTopic,
    message.key ?? '',
    message.payload,
    Object.fromEntries(Object.entries(headers).filter(([key]) => !key.startsWith('dlq.'))),
  );
});
replay.start();
```

DEAD(配信側。DB に残る)と DLQ(消費側。トピックに残る)は別の系統です。配信側はブローカー自体が落ちている状況なので、DLQ トピックには退避できません。

### プロジェクションの再構築

Read Model が壊れた場合や、プロジェクターのバグを直した場合は、`projectionManager.rebuild(projectorId)`(`reset` を呼んでから最初から投影し直す)を使います。手で行う場合は、チェックポイントを消して Read Model を空にします。

```sql
DELETE FROM projection_checkpoints WHERE projector_id = '<projectorId>';
-- Read Model のテーブルも TRUNCATE する
```

### スナップショットの無効化

集約のロジックの修正でスナップショットと整合しなくなった場合は、該当の行を消します。イベントからの復元に自動で戻るため安全です。

```sql
DELETE FROM snapshots WHERE aggregate_type = '<AggregateType>';
DELETE FROM snapshot_requests WHERE aggregate_type = '<AggregateType>';
```

### Saga の停滞

タイムアウトした Saga は SagaManager のタイムアウトの監視が処理します。配送に失敗し続けたコマンドは `saga_pending_commands` に `DEAD` で残るため、Outbox と同じく状態を確かめてキューに戻します。
