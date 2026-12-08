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
2. **集約**: クラス継承ではなく、イミュータブルなオブジェクト + 関数
   - `defineAggregate({ type, initial, evolve })` の形。状態変更は常に新しいオブジェクトを返す
   - コマンドは `Awe`(`{ aggregate, events }`)を返す。`emit` / `emitIf` / `emitAll` / `andThen` で合成する
3. **Kotlin 版とのデータ互換**: DB スキーマ(`V1__es_baseline.sql`)と JSON ペイロード形式は揃える。相互運用の保証はしない
4. **スコープ外**: CDC(Debezium)、SQLite、iOS ターゲット、KSP コード生成

## Kotlin → TypeScript の対応

| Kotlin | TypeScript |
|---|---|
| `@EventGroup` / `@SourcedEvent`(KSP) | スキーマ(Standard Schema 準拠)からの型推論 + 実行時シリアライザ。イベントの `type` / `aliases` は明示リテラル |
| `@StringValue` / `@Value`(KSP) | branded type + ファクトリ(`create(raise, value)` / `unsafeFrom(value)`) |
| sealed interface のイベント・エラー | `type` タグ付きの判別共用体(readonly なプレーンオブジェクト) |
| `suspend` / `Flow` | `Promise` / `AsyncIterable` + `AbortSignal` |
| Exposed `suspendTransaction`(reuse-or-create) | `AsyncLocalStorage` によるトランザクション伝播 |
| `Long` | `number`(DB の BIGINT は number に変換) |
| `Instant` | `Date`(保存は ISO-8601 文字列) |
| `Uuid.generateV7()` | UUIDv7 |
| Micrometer + OpenTelemetry | `@opentelemetry/api` に一本化 |
| Kotest `DescribeSpec` | Vitest `describe` / `it` |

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

P0 で整備する。整備後にここへ追記する(`pnpm build` / `pnpm test` / `pnpm lint` を想定)。
