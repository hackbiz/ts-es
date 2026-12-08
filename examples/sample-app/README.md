# サンプルアプリ(SNS サービス)

ts-es で作った SNS サービスのサンプルです(移植元: Kotlin 版の `sample-app`)。ユーザー登録・プロフィールの更新・退会、友達申請、日記を扱います。

## 構成

```
src/
├── domain/
│   ├── model/            # 集約(User / EmailRegistration / FriendRequest / Diary)、イベント、値オブジェクト、エラー
│   └── service/          # ドメインサービス(FriendRequestService)とクエリインターフェース
├── application/
│   ├── command/          # コマンド
│   ├── handler/          # コマンドハンドラー(オーケストレーションのみ)
│   └── event-handler/    # Read Model の更新(同期ハンドラー)とプロセスマネージャー
├── query/                # Read Model とクエリサービス
├── infrastructure/       # イベントシリアライザ、リポジトリ
├── sample-app.ts         # 配線(createEventSourcingFramework とコマンドバス)
└── main.ts               # compose.yaml の PostgreSQL と Kafka で一連の流れを動かすスクリプト
migrations/               # Read Model のテーブル(フレームワークのマイグレーションの後に適用する)
```

| コマンド | 集約 | 発行するイベント |
|---|---|---|
| `RegisterUser` | EmailRegistration | `EmailReserved` →(プロセスマネージャー)`user.registered` |
| `UpdateUserInfo` | User | `UserInfoUpdated`、メールアドレスを変えると `UserEmailChanged` →(プロセスマネージャー)`EmailReserved` / `EmailReleased` |
| `WithdrawUser` | User | `UserWithdrawn` →(プロセスマネージャー)`EmailReleased` |
| `SendFriendRequest` / `AcceptFriendRequest` | FriendRequest | `FriendRequestSent` / `FriendRequestAccepted` |
| `CreateDiary` / `UpdateDiary` | Diary | `DiaryCreated` / `DiaryUpdated` |

ショーケースとして、`src/` に型アサーション(`as` / `!`)・例外の `throw`・version の手計算が無いことを `test/showcase.test.ts` で検査しています。

## 動かす

リポジトリのルートで依存関係をインストールしてビルドしてから、PostgreSQL と Kafka を起動してスクリプトを実行します。PostgreSQL は初回起動時にマイグレーションを適用します。

```sh
pnpm install && pnpm build
cd examples/sample-app
docker compose up -d
pnpm start
docker compose down -v
```

## テスト

```sh
pnpm vitest run examples/sample-app
```

ドメインのテスト(`test/domain/`)は Docker なしで動きます。ユースケースの統合テスト(`test/integration/`)は Testcontainers で PostgreSQL と Kafka を起動します。

## メールアドレスの一意性

イベントソーシングでは集約がイベントストリームから復元されるため、集約をまたぐ一意性の制約(メールアドレスの重複の禁止)を保証しにくくなります(セット検証の問題)。Read Model は結果整合なので、Read Model を引いて確かめると競合状態が起きます。

### 方針の比較

| 方針 | 長所 | 短所 |
|---|---|---|
| **専用の集約 + プロセスマネージャー(採用)** | 1 コマンド 1 集約を保つ。イベントストアの楽観ロックで一意性を保証し、Read Model に依存しない。退会後の再利用を自然に表せる | 集約とプロセスマネージャーが増える。同じトランザクションで複数の集約を扱う前提 |
| Saga + 補償トランザクション | 分散環境でも動く | 一時的な不整合(予約済みだがユーザーが無い)が起きる。補償の実装が複雑 |
| 書き込み側の一意制約テーブル | 単純。RDB の一意制約をそのまま使える | イベントストアが唯一の真実の源という原則に反する。整合の維持が必要 |
| プロセスマネージャーで直列化 | 集約が増えない | スループットが落ち、スケールアウトしにくい |

### 実装

- `EmailRegistration` 集約の ID は、メールアドレスから決定的に導出する(`EmailRegistrationId.fromEmail`。Kotlin 版の `UUID.nameUUIDFromBytes` と同じ UUIDv3)。同じアドレスは常に同じ集約になり、イベントストアの楽観ロック(expectedVersion)が同じ集約への並行書き込みを防ぐ
- 状態は `RESERVED` / `RELEASED`。予約中のアドレスの予約は `EmailAlreadyExists`、解放済みのアドレスは別のユーザーで予約し直せる
- `UserCreationProcessManager` は、ユーザー登録による `EmailReserved`(`userName` を持つ)を受けて `user.registered` を発行する
- `EmailLifecycleProcessManager` は、`UserEmailChanged` で新しいアドレスを予約して古いアドレスを解放し、`UserWithdrawn` でアドレスを解放する
- プロセスマネージャーは同期ハンドラーとして、元のイベントの保存と同じトランザクションで動く(`database.transaction` が進行中のトランザクションに参加する)。プロセスマネージャーが raise すると全体がロールバックするため、メールアドレスの予約に失敗したらユーザーの変更も巻き戻る
