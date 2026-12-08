# PostgreSQL とスキーマ管理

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

## スキーマ

フレームワークのテーブルは、同梱のマイグレーション SQL `@ts-es/postgres/migrations/V1__es_baseline.sql` で作ります。SQL が唯一の定義で、Flyway などのマイグレーションツールや `psql` で適用します。

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f node_modules/@ts-es/postgres/migrations/V1__es_baseline.sql
```

| テーブル | 用途 |
|---|---|
| `events` / `event_global_sequence` | イベントストア(globalPosition の採番) |
| `outbox` | Outbox |
| `snapshots` / `snapshot_requests` | スナップショットとその生成リクエスト |
| `projection_checkpoints` | プロジェクションのチェックポイント |
| `saga_states` / `saga_pending_commands` | Saga の状態と、配送待ちのコマンド |
| `command_idempotency` | コマンドの冪等性 |

- アプリケーション自身のテーブル(Read Model など)は、別のマイグレーションでフレームワークのマイグレーションの後に適用します(例: `examples/sample-app/migrations/V1__sample_read_model.sql`)
- TIMESTAMP(タイムゾーンなし)の列には UTC の時刻を保存します
- スキーマは Kotlin 版(`V1__es_baseline.sql`)と揃えていますが、相互運用は保証しません
