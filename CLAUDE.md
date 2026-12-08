# ts-es

Kotlin 版イベントソーシング + DDD フレームワーク [hackbiz/eventsourcing](https://github.com/hackbiz/eventsourcing) の TypeScript 移植。
移植元はローカルの `../eventsourcing` にある。挙動の正は常に移植元のコードとテスト。

## 進め方

- フェーズごとの GitHub issue(P0〜P9)に沿って進める。1 フェーズ = 1 ブランチ = 1 PR を基本とし、PR は対応する issue を閉じる
- テストファースト。対応する Kotlin テストを先に Vitest へ移植し、失敗を確認してから実装する
- 移植元にない機能や投機的なコードは足さない。未使用の import / 関数 / パラメータを残さない
- 設計判断を変える必要が出たら、実装する前に issue にコメントして確認を取る

## 確定済みの設計判断

1. **エラー処理**: Arrow の Raise を `raise: Raise<E>` の明示的な第1引数として移植する
   - 失敗しうる関数は `raise` を第1引数に取る。境界では `either((raise) => …)` が `Result<E, A>` を返す
   - `ensure(raise, cond, () => error)` / `ensureNotNull(raise, value, () => error)` を提供する
   - ビジネスロジックで例外を throw しない。例外は回復不能な状況のみ
   - raise シグナルは内部的に throw で実装するため、ライブラリ内の `try/catch` は必ずシグナルを再 throw する
   - `Raise<E>` はブランド付きの関数型で、`either` からしか得られない。`E` について反変(`Raise<AppError>` は `Raise<NotFound>` として渡せる)
   - `either` はブロックが Promise を返すと `Promise<Result<E, A>>` を返す(同期・非同期で同じ関数)
   - `Result<E, A>` は `{ ok: true, value } | { ok: false, error }`
   - 入れ子の `either` では、各 `raise` は自分を発行した `either` にだけ届く
   - **シグナルの握りつぶし**: raise された後にブロックが正常終了した(ユーザーの `try/catch` がシグナルを握りつぶした)場合、`either` は誤用として `Error` を投げる(`cause` に raise したエラー)。シグナルを握りつぶした後に別の例外を投げた場合はその例外をそのまま伝える。回復したい場合は内側で `either` を使い、`Result` で分岐する
   - `either` の終了後に `raise` を呼ぶと `Error` を投げる
2. **集約**: クラス継承ではなく、イミュータブルなオブジェクト + 関数
   - `defineAggregate({ type, initial, evolve })` の形。状態変更は常に新しいオブジェクトを返す
   - `initial` は `{ event: 初期化イベントの type, create: (初期化イベント) => 状態 }`(Kotlin の `AggregateFactory`)。`evolve` は初期化後のイベントを状態に適用する純粋関数
   - 集約は `Aggregate<S>`(状態 + `version`)。version はフレームワークが管理し、状態に含められない
   - 定義オブジェクトが `create(初期化イベント)` / `emit(集約, ...イベント)` / `reconstitute(イベント列)` を持つ。`create` と `emit` は `Awe` を返し、1イベントごとに version を1進める
   - コマンドは `Awe`(`{ aggregateType, aggregate, events }`)を返す。`emit` / `emitIf` / `emitAll` は集約を受け取って `Awe` を返し、`andThen` で連鎖する。保存時の楽観ロックには `expectedVersion(awe)` を使う
   - `Awe.aggregateType` は定義の `type` で、イベントの保存と配信(`dispatchAwe` / イベント自動ディスパッチ)に使う。集約の状態には含めない(#3 で変更)
   - 使用例は `packages/testing/fixtures/counter.ts` と README を参照
3. **イベントとシリアライズ**
   - イベントは `defineEvent({ type, aliases?, schema, defaults? })` で定義し、型は `EventOf<typeof X>` で得る。`schema` は Standard Schema 準拠で、ペイロード(`type` を除くフィールド)の検証と変換を担う
   - イベントの `type` は判別子であり永続化識別子(eventType)でもある。旧識別子は `aliases` に残す
   - `createEventSerializer([...定義])` がシリアライザを作る。ペイロードは `type` を除いた JSON(Kotlin 版と同じ形)。識別子の重複は構築時に例外
   - シリアライザとイベントストアのインフラ境界は例外で失敗を通知し、リポジトリが `DeserializationError` に変換する
   - アップキャスターは `EventUpcaster`(`{ eventType, fromVersion, toVersion, upcast(oldPayload: string): string }`、移植元と同じ文字列ベース)と `jsonObjectUpcaster({ …, upcast: (tree) => tree })`。チェインは `createEventUpcasterChain(upcasters, { currentVersions? })` で作るイミュータブルなオブジェクトで、不正な登録(`fromVersion >= toVersion`、重複)は構築時に例外
   - `createVersionedEventSerializer(delegate, chain, { codec? })` が `EventSerializer` を包む。保存済み eventType を `canonicalEventType` で解決してからチェインを照会し、schemaVersion が最新でない場合だけアップキャストする。`currentSchemaVersion` はチェインから導出する
   - スキーマ進化: リネームは `type` + `aliases`、省略可能なフィールドの追加はスキーマで省略可能にする、必須フィールドの追加は `defaults` かアップキャスター
4. **値オブジェクトと集約ID**: `stringValue(name, options)` / `value(name, { validate })` / `defineAggregateId(name)` がブランド型のファクトリを返す。Kotlin 版のスコープ(`ValueReconstructionScope` など)は移植しない
5. **リポジトリ・ストア**: `createEventSourcedRepository` / `createTimeTravelRepository` などのファクトリ関数がオブジェクトを返す。集約の状態は `id` を持つ。`InMemoryEventStore` は `@ts-es/testing` に置く
   - スナップショット: `createSnapshotAwareRepository({ eventStore, serializer, aggregate, snapshotStore?, snapshotRequestStore?, snapshotStrategy?, logger? })`。スナップショット以降のイベントは集約定義の `emit` で適用する。`save(raise, awe)` は `expectedVersion(awe)` で保存し、戦略が必要と判定したらリクエストを記録するだけ(生成は `createSnapshotWorker` が非同期に行う)。タイムトラベルはスナップショットを使わない
   - リポジトリはスナップショットシリアライザを受け取らない(シリアライズはスナップショットストアの責務)。スナップショットストアは集約タイプをまたぐため状態を `unknown` で扱い、リポジトリが自分の集約タイプのスナップショットを読むところでだけ型を絞る
   - `SnapshotStrategy` は aggregateType を引数で受け取る(`shouldTakeSnapshot({ aggregateType, aggregate, currentVersion, eventsSinceSnapshot })`)。戦略は `eventCountSnapshotStrategy(config?)` / `alwaysSnapshotStrategy` / `neverSnapshotStrategy`
   - `createSnapshotWorker` はタイマーでポーリングする。`stop()` は実行中のポーリングの完了を待つ `Promise` を返す。CoroutineScope の注入と `close()` は移植しない。時間の設定はミリ秒
   - 握りつぶす失敗(スナップショットの読み込み・リクエストの記録・ワーカーの処理)は `{ warn(message), error(message) }` のロガー(既定は `console`)に出す。リクエストのステータスは `'PENDING' | 'PROCESSED' | 'DEAD'`
6. **コマンドバスとメッセージング**
   - コマンドは `type` タグ付きのプレーンオブジェクト `Command<T, R>`。結果の型 `R`(`Awe`)は型上だけのプロパティで運び、`CommandBus.dispatch` の戻り値型はコマンドの型から推論される
   - 値は `createCommand<C>({ type, ...fields })` で作る。commandId(UUIDv7)と metadata を省略すると構築時に一度だけ生成する(Kotlin の `SimpleCommand`)
   - `simpleCommandBusBuilder().register(type, handler).build()` がコマンドの `type` でルーティングする。未登録は `HandlerNotFound` を raise、重複登録は構築時に例外
   - コマンドハンドラ・ミドルウェア・`EventDispatcher`・イベントハンドラは `raise: Raise<DomainError>` を第1引数に取り、同期・非同期のどちらで結果を返してもよい
   - ミドルウェアは `withMiddleware(bus, ...middlewares)` で先頭から順に適用する。ロギングは core に依存を足さず、`info(message)` を持つロガー(既定は `console`)を受け取る
   - イベントハンドラの DSL は `eventHandler<E>(({ on, onEvent }) => …)`。イベントの `type` でルーティングする
   - `InMemoryCommandIdempotencyStore` は `@ts-es/testing` に置く。使用例は `packages/testing/fixtures/counter-commands.ts` と README を参照
7. **テスト支援(`@ts-es/testing`)**
   - Given-When-Then フィクスチャは `aggregateFixture(Counter.reconstitute)` が返す `{ given, givenNothing }`(分割代入できる)。Kotest の Spec 基底クラス(`EventSourcingSpec`)は移植しない
   - `given(...events).whenCommand((raise, aggregate) => awe)` / `givenNothing().whenCreate((raise) => awe)` の後に `thenEvents` / `thenState` / `thenError` で検証する。`raise` は `Raise<DomainError>`、コマンドは同期関数
   - Kotlin の reified 型引数による判定は `type` 文字列による判定に置き換える(`single('CounterIncremented', …)`、`thenError<CounterTooLarge>('CounterTooLarge', …)`)
   - 検証の失敗は `node:assert` の `AssertionError` で通知し、テストランナーに依存しない。失敗メッセージにはエラー・集約・イベントの内容を含める
   - インメモリ実装は、実装するインターフェースと同じフェーズで追加する(スナップショット系は P5 で追加済み、Saga / Outbox / Projection 系は P6)
   - 共有フィクスチャ(Counter とそのコマンド)は公開しない `packages/testing/fixtures/` に置き、各パッケージのテストから相対パスで参照する
   - Docker ガードは `dockerTestsEnabled()`(`CI=true` なら常に true、それ以外は Testcontainers がランタイムを見つけられるか)。`testcontainers` は `@ts-es/testing` の optional な peer dependency
8. **PostgreSQL(`@ts-es/postgres`)**
   - DB クライアントは `pg`(node-postgres)。利用者が `Pool` を作って渡すため peer dependency にする
   - `createPostgresDatabase(pool)` がトランザクション境界 `transaction(block, { isolationLevel?, topLevel? })` を返す。reuse-or-create で、進行中のトランザクションは PostgresDatabase ごとの `AsyncLocalStorage` で伝播する。ブロックが例外(raise のシグナルを含む)を投げたらロールバックして投げ直す。`topLevel: true` は Exposed の `inTopLevelSuspendTransaction`
   - ストアはファクトリ関数(`createPostgresEventStore(database, serializer)` など)で、すべての DB アクセスを `database.transaction` で行う
   - BIGINT は文字列で受け取り、`Number.isSafeInteger` を検証して number にする(範囲外は例外)。bytea はコピーしたプレーンな `Uint8Array` で返す
   - TIMESTAMP(タイムゾーンなし)には UTC の時刻を保存する。書き込みは ISO-8601 文字列、読み出しは `AT TIME ZONE 'UTC'` で timestamptz に戻す
   - DB エラーの判定は `instanceof` ではなく SQLSTATE と制約名で行う(pg が複数インストールされても判定できるように)
   - マイグレーション SQL は `packages/postgres/migrations/` に置き、`@ts-es/postgres/migrations/*` で公開する。SQL が唯一の定義なので、移植元の `MigrationParityTest`(Exposed のテーブル定義との乖離検出)は移植しない
   - 統合テストは Testcontainers(`postgres:19-alpine`)で、テストファイルごとにコンテナを起動して同梱のマイグレーション SQL を適用する(`packages/postgres/test/support/postgres.ts`)
   - スナップショット系のストア(`createPostgresSnapshotStore(database, serializer)` / `createPostgresSnapshotRequestStore(database)`)は P5 で実装済み。Outbox・Saga・Projection 系のストアと TransactionalEventDispatcher は P6 で、インターフェースと一緒に実装する(#5 のコメント)
   - スキーマ進化の 3 シナリオ(移植元の integration-tests の `SchemaEvolutionTest`)は `packages/postgres/test/schema-evolution.test.ts` で検証する
9. **Kotlin 版とのデータ互換**: DB スキーマ(`V1__es_baseline.sql`)と JSON ペイロード形式は揃える。相互運用の保証はしない
10. **スコープ外**: CDC(Debezium)、SQLite、iOS ターゲット、KSP コード生成

## Kotlin → TypeScript の対応

| Kotlin | TypeScript |
|---|---|
| `@EventGroup` / `@SourcedEvent`(KSP) | スキーマ(Standard Schema 準拠)からの型推論 + 実行時シリアライザ。イベントの `type` / `aliases` は明示リテラル |
| `@StringValue` / `@Value`(KSP) | branded type + ファクトリ(`create(raise, value)` / `unsafeFrom(value)`) |
| sealed interface のイベント・エラー | `type` タグ付きの判別共用体(readonly なプレーンオブジェクト) |
| KClass によるルーティング(コマンドバス、イベントハンドラ DSL) | `type` 文字列によるルーティング |
| `SnapshotAwareRepository`(抽象クラス) | `createSnapshotAwareRepository`(`createEmpty` / `parseId` / `deserializeEvent` の override は不要) |
| `EventUpcasterChain.register` / `registerCurrentVersion` | `createEventUpcasterChain(upcasters, { currentVersions })` |
| `Duration`(ワーカーの設定) | ミリ秒の `number` |
| SLF4J | `info(message)` を持つロガー(既定は `console`) |
| `suspend` / `Flow` | `Promise` / `AsyncIterable` + `AbortSignal` |
| Exposed `suspendTransaction`(reuse-or-create) | `AsyncLocalStorage` によるトランザクション伝播 |
| `Long` | `number`(DB の BIGINT は number に変換) |
| `Instant` | `Date`(保存は ISO-8601 文字列) |
| `Uuid.generateV7()` | UUIDv7 |
| Micrometer + OpenTelemetry | `@opentelemetry/api` に一本化 |
| Kotest `DescribeSpec` | Vitest `describe` / `it` |
| Kotest のマッチャー(テスト支援内) | `node:assert` |
| `@EnabledIf(DockerRequired::class)` | `describe.runIf(await dockerTestsEnabled())` |

## パッケージ構成

pnpm ワークスペースのモノレポ。ESM のみ。

```
packages/
├── core/       # @ts-es/core      ← framework (commonMain + jvmMain)
├── postgres/   # @ts-es/postgres  ← framework-jdbc(CDC を除く)
├── kafka/      # @ts-es/kafka     ← framework-kafka
├── otel/       # @ts-es/otel      ← framework の observability
└── testing/    # @ts-es/testing   ← framework-test-support
examples/
└── sample-app/ # ← sample-app
```

- `core` は実行時依存を最小に保つ。インフラ依存(DB、Kafka、OTel)を `core` に入れない
- ドメイン層の原則は移植元と同じ: イミュータブル、IO なし、リポジトリはドメイン層に置かない、ハンドラにビジネスロジックを書かない

## バージョン方針

言語・ランタイム・ライブラリは、導入時点の最新安定版を使う。記憶に頼らず `npm view <pkg> version` で確認し、API は Context7 で現行ドキュメントを確認する。

2026-12-08 時点の参考値: Node.js 26(LTS)、pnpm 12、TypeScript 7.0、Vitest 5.1、Biome 2.6。

## コーディング規約

- `strict` に加えて `noUncheckedIndexedAccess` / `exactOptionalPropertyTypes` を有効にする
- 公開 API の型はすべて `readonly`。ミュータブルなコレクションを公開しない
- `any` と型アサーション(`as`)は境界の実装内部に閉じ込め、理由をコメントする
- `enum` は使わず、文字列リテラルの共用体を使う
- コメントとテスト名は日本語、識別子は英語
- コミットメッセージは移植元と同じ形式(`feat(core): …` の Conventional Commits、本文は日本語)

## コマンド

Node のバージョンは `.node-version`、pnpm のバージョンは `package.json` の `packageManager` で固定している。

```sh
pnpm install      # 依存関係のインストール
pnpm lint         # Biome による lint とフォーマットチェック
pnpm format       # Biome による自動修正
pnpm typecheck    # tsc による型チェック(src とテスト)
pnpm build        # 各パッケージを dist/ にビルド
pnpm test         # Vitest(*.test.ts)と型テスト(*.test-d.ts)
```

- テストは `packages/*/test/` に置く。複数パッケージで共有するフィクスチャは `packages/testing/fixtures/` に置く。型テストは `*.test-d.ts` に `expectTypeOf` / `@ts-expect-error` で書く
- テストと型チェックでは、パッケージ間の import(`@ts-es/core` など)をビルド前のソースで解決する(`vitest.config.ts` の alias と `tsconfig.json` の paths)。パッケージを追加したら両方に足す
- CI(`.github/workflows/ci.yml`)は lint → typecheck → build → test を実行する
