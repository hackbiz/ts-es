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
   - `createSnapshotWorker` はタイマーでポーリングする。ライフサイクルは P6 のワーカーと同じ(設計判断 9)。時間の設定はミリ秒
   - 握りつぶす失敗(スナップショットの読み込み・リクエストの記録・ワーカーの処理)は `Logger`(`{ warn(message), error(message) }`、既定は `console`)に出す。リクエストのステータスは `'PENDING' | 'PROCESSED' | 'DEAD'`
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
   - インメモリ実装は、実装するインターフェースと同じフェーズで追加する(スナップショット系は P5、Outbox / Projection / Saga 系は P6 で追加済み)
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
   - 統合テストは Testcontainers(`postgres:19-alpine`)で、テストファイルごとにコンテナを起動して同梱のマイグレーション SQL を適用する(`packages/testing/fixtures/postgres.ts`)
   - スナップショット系のストア(`createPostgresSnapshotStore(database, serializer)` / `createPostgresSnapshotRequestStore(database)`)は P5 で実装済み
   - P6 で追加: `createPostgresOutboxStore(database)` / `createPostgresProjectionCheckpoint(database)` / `createPostgresSagaStore(database, serializer)` / `createPostgresSagaCommandStore(database)` / `createTransactionalEventDispatcher({ database, eventStore, eventSerializer, outboxStore?, topicResolver?, syncHandlers?, publishMode? })`
   - Outbox のクレームは `pg_advisory_xact_lock` でクレーム同士を直列化 → `SELECT … FOR UPDATE SKIP LOCKED`(同じ集約に他インスタンスの有効なクレームがあれば集約ごと除外)→ UPDATE の順で、1 トランザクションで行う。直列化は移植元に無いが、無いと並行するクレームが同じ集約を分け合い順序が逆転する(P9、issue #10 のコメント)。`markAsFailed` は retry_count の増加と DEAD への遷移を 1 つの UPDATE の式で行い、存在しない ID は例外
   - 複数のストアをまたぐ原子性(TransactionalEventDispatcher のイベント保存 + Outbox + 同期ハンドラー、Saga ストアの `updateWithCommands`)は `database.transaction` の reuse で実現する。そのため組み合わせるストアは同じ `database` から作る
   - TransactionalEventDispatcher の Outbox の eventType はイベントの `type`。OUTBOX / BOTH で `outboxStore` / `topicResolver` が無ければ構築時に例外。公開モード指定のオーバーロードと単一イベント版は移植せず、`withPublishMode(mode)` で代える
   - プロジェクションのギャップ検出は持たない(移植元と同じ)。イベントストアが globalPosition の採番をコミットまで直列化することで読み飛ばしを防ぎ、`packages/postgres/test/projection-catch-up.test.ts` で検証する
   - スキーマ進化の 3 シナリオ(移植元の integration-tests の `SchemaEvolutionTest`)は `packages/postgres/test/schema-evolution.test.ts` で検証する
9. **非同期処理(Outbox / EventConsumer / Projection / Saga)**
   - ワーカー(`createOutboxRelay` / `createEventConsumer` / `createProjectionManager` の追跡 / `createSagaManager` のタイムアウト監視 / `createSagaCommandWorker` / `createSnapshotWorker`)は `start()` / `stop(): Promise<void>` / `isRunning` を持ち、ファクトリの `signal?: AbortSignal` を受け取る。`signal` は移植元で注入する CoroutineScope に当たり、中断されるとワーカーが止まる。`stop()` は外部の signal を中断せず、処理中のバッチ(Consumer は処理中のメッセージ)の完了を待つ。`close()` と scope の注入は移植しない
   - ポーリングとスリープは `src/internal/background.ts`(`createBackground` / `sleep` / `repeatEvery`)にまとめる。タイマーを使うテストは `vi.useFakeTimers()` で決定的に動かす
   - ストア・`EventPublisher`・`SagaCommandDispatcher`・`AsyncEventHandler`・Projector はインフラ境界なので、失敗を例外で通知する(リトライや ErrorStrategy が例外を受ける)。ストアのメソッドはすべて `Promise` を返す
   - `Logger`(`{ warn, error }`、既定は `console`)に握りつぶす失敗を出す(P5 の `SnapshotLogger` を改名)。移植元の debug / info ログは移植しない
   - Outbox: `OutboxEntry`(+ `outboxEntry()`)/ `OutboxStatus`(`'PENDING' | 'PROCESSED' | 'DEAD'`)/ `OutboxStore` / `createOutboxRelay({ outboxStore, eventPublisher, config?, logger?, signal? })`。集約単位の lease クレーム、失敗は指数バックオフでリトライして同じ集約の後続を保留、`maxRetryCount` 超過は DEAD にして後続を解放する
   - Consumer: `AsyncEventHandler`(`handledEventTypes` は eventType の集合)/ `createEventConsumer({ subscriber, config, eventSerializer?, logger?, signal? })`。`addHandler` / `onMessage` / `onEvent` はトピックに `string | readonly string[]` を取り、開始後の登録は例外
   - Projection: `defineProjector` / `defineStoredEventProjector` がインターフェースのデフォルトメソッド(`canHandle` / `reset`)を補う。`createProjectionManager({ eventStore, checkpoint, projectors, config?, logger?, signal? })` は eventSerializer を受け取らない(移植元でも未使用)。`MultiEventProjector` は移植しない
   - Saga: `SagaState`(`timeoutAt?` / `correlationId?` は省略可能)/ `SagaCommand`(`{ type, commandId }`。永続化の commandType は `type`)/ `SagaTransition` は `type` タグ付きの判別共用体で、同名の値が `proceed` / `compensate` / `complete` / `fail` / `ignore` のファクトリを持つ。`defineSaga({ … })` の `onTimeout` の既定は `Fail(TIMEOUT)`
   - `SagaStore` は Saga タイプをまたぐため状態を `SagaState` で扱う(スナップショットストアと同じ)。バージョンは `SagaStateEnvelope` で運び、状態には含めない
   - Saga コマンドの配送: `createSagaCommandDelivery({ commandStore, serializer, dispatcher, maxRetryCount?, logger? })` を `createSagaManager` の `config.commandDelivery` に渡すと at-least-once(状態の更新とコマンドの保存を 1 トランザクション → 即時ディスパッチ → `createSagaCommandWorker` が回収)。`createCommandBusSagaCommandDispatcher(commandBus)` は raise された `DomainError` を `cause` に持つ `Error` に変換して投げる。`dispatchAll` は移植しない
   - インメモリ実装と Saga のフィクスチャ(`packages/testing/fixtures/order-saga.ts`)は `@ts-es/testing` 側。`StandaloneOutboxRelay` は移植しない(`start()` / `stop()` と `signal` で足りる)
10. **Kafka(`@ts-es/kafka`)**
   - クライアントは `@platformatic/kafka`(純 TypeScript・ESM)。`kafkajs` はメンテナンス停止、`@confluentinc/kafka-javascript` は Node ABI ごとのネイティブバイナリに依存するため採らない(issue #8 のコメント)。パブリッシャー・サブスクライバーがクライアントを内部で作るため、通常の dependency にする
   - `KafkaConfig` は型と同名の値(`create(init?)` / `development()` / `dockerCompose()` / `dlqTopicFor(topic)` / `toProducerOptions(config)` / `toConsumerOptions(config, groupId)`)。`producerConfig` / `consumerConfig` は移植元の文字列の Map ではなく、クライアントのオプションの部分オブジェクトで、既定値より優先される
   - 既定値は移植元の Properties に対応させる: `acks: -1`(all)/ `idempotent: true` / `retries: 3` / `autocommit: false` / `fallbackMode: 'earliest'`(`auto.offset.reset`)。Java クライアントに合わせて `autocreateTopics: true`
   - `createKafkaEventPublisher(config?)` はプロデューサーを最初の公開で作る。`publishBatch` は 1 回の send で送る
   - `createKafkaEventSubscriber(config?)` の `subscribe` は反復を始めたときにコンシューマーを作り、コミット済みオフセットの次から読む。反復の終了(`break`)か `close()` でコンシューマーを閉じてグループを抜ける。`close()` 後の `subscribe` はすぐに終わる
   - バックプレッシャは `MessagesStream`(Readable)の `highWaterMark = subscriberBufferCapacity` で、満杯の間はフェッチを止める(移植元の pause / resume に当たる)。heartbeat は読み出しと独立して続く
   - リバランスはクライアントに任せる。`commit()` は即時に送り、剥奪されたパーティションへのコミットはしない(引き継ぎ先が再配信する)。移植元と違い、剥奪されたパーティションのバッファ済みメッセージを破棄しない(重複はあり得るが欠落しない)
   - `commit()` はコミットの完了で解決し、失敗は例外。購読の終了後の `commit()` は例外(クライアント単体では何もせずに成功するため、ラッパーで判定する)。offset / timestamp(bigint)は `Number.isSafeInteger` を検証して number、payload はコピーしたプレーンな `Uint8Array`
   - ログは出さない(移植元のログは info / debug と、例外として伝える失敗のログだけ)
   - 統合テストは `@testcontainers/kafka` の `KafkaContainer`(`confluentinc/cp-kafka:8.4.1`、KRaft。Node 版は `apache/kafka` イメージに未対応)を `packages/testing/fixtures/kafka.ts` で起動する(P9 でサンプルアプリと共有するため移動)。ブローカーの一時停止は Docker の pause / unpause
   - 完了条件(Outbox → Kafka → Consumer がブローカーの一時停止と再開をまたいでも欠落・順序逆転しない)は、移植元の integration-tests の `MultiInstanceOutboxKafkaTest` を移植した `packages/kafka/test/outbox-kafka.test.ts` で検証する。PostgreSQL のヘルパー `usePostgres` は `packages/testing/fixtures/postgres.ts` に置く
11. **フレームワーク配線と可観測性(`createEventSourcingFramework` / `@ts-es/otel`)**
   - フレームワークは `@ts-es/postgres` の `createEventSourcingFramework(options)`(移植元は framework-jdbc)。Builder ではなくオプションオブジェクトで、必須は `database` と `eventSerializer`(移植元が暗黙に使う Exposed のグローバル接続を明示する。ServiceLoader による自動発見は移植しない)
   - 計測のフックは core の `Instrumentation`(`{ eventStore?, snapshotStore?, outboxRelay?, commandBusMiddleware?, projectionManager? }`、実行時依存ゼロの型)。`@ts-es/otel` の `otelMetrics({ meterProvider, prefix?, tags?, enable…Metrics? })` / `otelTracing({ tracerProvider, propagateCorrelationId? })` が返し、フレームワークの `metrics` / `tracing` に渡す。core と `@ts-es/postgres` は OpenTelemetry に依存しない。`@opentelemetry/api` は `@ts-es/otel` の peer dependency
   - ストア(イベント・スナップショット)と Outbox Relay は tracing → metrics の順に包む(最外は metrics)。`applyMiddleware` の実行順は tracing → metrics → 冪等性 → イベントのディスパッチ。`commandBus((builder) => builder.register(…))` が推奨の経路で、イベントのディスパッチのミドルウェアの登録忘れが起きない
   - `eventStore` / `snapshotStore` は `(components: FrameworkComponents) => store` のファクトリ(`components` は `database` / バージョニング適用後の `eventSerializer` / `snapshotSerializer` / `upcasterChain`)。それ以外のストアはインスタンスを渡す。既定はすべて `database` から作る PostgreSQL 実装(イベントストア、`snapshotSerializer` があればスナップショットストア、チェックポイント、スナップショットリクエストストア、Saga コマンドストア)。`outboxStore` と `sagaStore` に既定は無い
   - 構成要素は構築時にすべて作る(移植元の `by lazy` は移植しない。TS のファクトリは生成時に IO をしない)。構成の誤り(空の `projectors` / `sagas` / `handlers`、スナップショットストアの無い `snapshotWorker`)は構築時に例外
   - `versioning: { upcasters?, currentVersions?, codec? }` で `createVersionedEventSerializer` に包む。`processManagers` のファクトリにはプロセスマネージャーを含まないベースのディスパッチャーが渡る。Kafka の設定の代わりに `eventPublisher` を受け取り、`outboxStore` と揃えば Outbox Relay を配線する(`@ts-es/postgres` を `@ts-es/kafka` に依存させない)。`logger` はフレームワークが作るワーカーに渡す
   - `start()`(snapshotWorker → outboxRelay → Projection の追跡 → Saga のタイムアウト監視 → Saga コマンドワーカー。起動中の `start()` は例外)/ `stop(): Promise<void>`(逆順。停止後は再 `start()` できる)。移植しないもの: `close()`、`requiredTables` / `createSchema`、CDC、`kafkaConfig` / `kafkaSubscriber`、`metricsConfig` / `tracingConfig`
   - メトリクスは名前・属性を移植元に揃える(prefix の既定は `eventsourcing`)。Timer → 単位 `s` のヒストグラム、DistributionSummary → ヒストグラム、Counter → Counter、Gauge → ObservableGauge。command 属性と `CommandBus.dispatch {…}` のスパン名はコマンドの `type`、error_type はエラーの `type`
   - Projection のゲージは 1 つの計器に projector 属性で観測し、チェックポイントと最新ポジションを `snapshotTtl`(既定 10000 ミリ秒)の間キャッシュする。移植元で未使用の `enableSagaMetrics` は移植しない
   - Saga の計測は移植元どおり SagaManager を包む `EventHandler`(`createMetricsSagaEventHandler` / `createTracedSagaEventHandler`)で、フレームワークは自動配線しない。Outbox Relay のメトリクスは移植元と同じく、デコレータの `processOnce` を呼んだときだけ記録される(`start()` のポーリングは包んだ Relay 自身の `processOnce` を呼ぶ)
   - トレーシングは `createTracingHelper({ tracerProvider, propagateCorrelationId? })` の `withSpan(name, options, block)`。`context.with` でスパンをアクティブにし、非同期境界をまたぐ伝播は OTel のコンテキストマネージャー(Node では `AsyncLocalStorageContextManager`)に任せる。raise しうるブロックは `withRaiseSpan(raise, …)` で、内側の `either` で受けて `raised=true` を付け、外側に raise し直す(core の `isRaiseSignal` は公開しない)
   - テストは `packages/otel/test/support/otel.ts`(OTel SDK の `MeterProvider` + `collect()` する MetricReader、`TracerProvider` + `InMemorySpanExporter`)。SDK のスパンのエクスポートは非同期なので `forceFlush` してから読む
12. **サンプルアプリ・統合テスト・公開準備(P9)**
   - `examples/sample-app`(private の `@ts-es/sample-app`)は移植元の sample-app の SNS サービス(User / FriendRequest / Diary / EmailRegistration)。層構成(`domain/model` / `domain/service` / `application/{command,handler,event-handler}` / `query` / `infrastructure`)を移植元に揃え、配線は `src/sample-app.ts` の `createSampleApp({ database, publishMode?, eventPublisher? })`
   - Read Model は SQLite ではなく PostgreSQL(`examples/sample-app/migrations/V1__sample_read_model.sql`、TIMESTAMPTZ)。同期ハンドラーが `database.transaction` の reuse でイベントの保存と同じトランザクションで更新する
   - ドメインサービス(`createFriendRequestService`)はリポジトリではなくドメインのクエリインターフェース(`FriendRequestQueries`)に依存し、非同期。移植元のハンドラーにある `when`(メールアドレスの予約の新規作成か再予約か)はドメインの `reserveEmail(raise, existing, …)` に移す。移植元で未使用のクエリとエラー型は移植しない
   - `EmailRegistrationId.fromEmail` は Java の `UUID.nameUUIDFromBytes` 互換の UUIDv3(MD5)。移植元の `DockerVerification` は `src/main.ts` + `compose.yaml`(`pnpm start`)
   - 完了条件(サンプルアプリに型アサーション・例外の throw・version の手計算が無い)は `examples/sample-app/test/showcase.test.ts` がコメントを除いたソースを正規表現で検査する(TypeScript 7 はコンパイラ API を JS に公開しないため)
   - README の Getting Started は `examples/getting-started/main.ts` と同一で、`test/readme.test.ts` が README のコードブロック(`<!-- getting-started:… -->` の直後)との一致・インストールするパッケージ・データベースの手順を検証し、Testcontainers の PostgreSQL に対して `node main.ts` を子プロセスで実行する。README を変えたら `main.ts` も変える
   - 統合テスト: マルチインスタンスのイベントストアと Saga の重複配信は `packages/postgres/test/`(`multi-instance-event-store.test.ts` / `saga-duplicate-delivery.test.ts`)。`usePostgres({ truncate, migrations? })` は追加のマイグレーションを適用でき、`pause()` / `unpause()` でコンテナを一時停止する
   - ドキュメントは README(概要と Getting Started)と `docs/*.md`(機能別のガイド、運用ガイド、リリース手順)に分ける
   - 公開: 5 パッケージのバージョンを揃え(`0.1.0`)、`publishConfig`(`access: public` / `provenance: true`)・`repository.directory`・`engines`・`files`(`dist` / `src`、postgres は `migrations` も)・パッケージごとの README / LICENSE を持つ。`test/package-manifests.test.ts` がマニフェストと `pnpm pack --dry-run` の中身を検証する(ビルド済みの `dist` を見る)。`.github/workflows/release.yml` が `v*` タグで検証後に `pnpm -r publish` する(Trusted Publishing か `NPM_TOKEN`)
13. **Kotlin 版とのデータ互換**: DB スキーマ(`V1__es_baseline.sql`)と JSON ペイロード形式は揃える。相互運用の保証はしない
14. **スコープ外**: CDC(Debezium)、SQLite、iOS ターゲット、KSP コード生成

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
| SLF4J | `info(message)` を持つロガー(コマンドバス)/ `Logger`(`warn` / `error`)。既定は `console` |
| 注入する `CoroutineScope` / `Job`(ワーカー) | ファクトリの `signal?: AbortSignal` + `start()` / `stop(): Promise<void>` |
| `SagaTransition`(sealed class) | `type` タグ付きの判別共用体 + 同名のファクトリ |
| `suspend` / `Flow` | `Promise` / `AsyncIterable` + `AbortSignal` |
| Exposed `suspendTransaction`(reuse-or-create) | `AsyncLocalStorage` によるトランザクション伝播 |
| `KafkaConfig`(data class + Properties) | `KafkaConfig`(型と同名の値)+ `@platformatic/kafka` のオプション |
| `KafkaConsumer` の pause / resume と `ConsumerRebalanceListener` | `MessagesStream` の `highWaterMark` とクライアントのリバランス処理 |
| `Long` | `number`(DB の BIGINT は number に変換) |
| `Instant` | `Date`(保存は ISO-8601 文字列) |
| `Uuid.generateV7()` | UUIDv7 |
| Micrometer + OpenTelemetry | `@opentelemetry/api` に一本化(`@ts-es/otel`)|
| `EventSourcingFramework.builder()…build()`(遅延初期化) | `createEventSourcingFramework(options)`(構築時に作る)+ `Instrumentation` |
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
├── otel/       # @ts-es/otel      ← framework の observability(フレームワークの配線は postgres)
└── testing/    # @ts-es/testing   ← framework-test-support
examples/
├── sample-app/      # ← sample-app(private)
└── getting-started/ # README の Getting Started(private)
test/                # リポジトリ全体のテスト(公開するパッケージのマニフェスト)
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

- テストは `packages/*/test/` / `examples/*/test/` / `test/` に置く。`test/package-manifests.test.ts` と `examples/getting-started` のテストはビルド済みの `dist` を使うため、`pnpm build` の後に実行する。複数パッケージで共有するフィクスチャは `packages/testing/fixtures/` に置く。型テストは `*.test-d.ts` に `expectTypeOf` / `@ts-expect-error` で書く
- テストと型チェックでは、パッケージ間の import(`@ts-es/core` など)をビルド前のソースで解決する(`vitest.config.ts` の alias と `tsconfig.json` の paths)。パッケージを追加したら両方に足す
- CI(`.github/workflows/ci.yml`)は lint → typecheck → build → test を実行する
