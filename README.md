# ts-es

TypeScript による DDD(ドメイン駆動設計)+ イベントソーシング + CQRS のためのライブラリ。
Kotlin 版 [hackbiz/eventsourcing](https://github.com/hackbiz/eventsourcing) の移植です。

> [!NOTE]
> 現在は実装前の段階です。進捗は [Issues](https://github.com/hackbiz/ts-es/issues) のフェーズ別 issue を参照してください。

## 目指すもの

- **型安全なイベントソーシング** — イミュータブルな集約、判別共用体によるイベントとエラー
- **値としてのエラー** — 例外ではなく `Raise<E>` / `Result<E, A>` による宣言的なエラー処理
- **スキーマ駆動** — コード生成なしで、スキーマからイベント型とシリアライザを導出
- **楽観的排他制御** / **スナップショット** / **イベントバージョニング(アップキャスト)**
- **コマンドバス** / **Outbox パターン** / **Saga** / **Projection**
- **PostgreSQL** / **Kafka** / **OpenTelemetry** 統合
- **テスト支援** — Given-When-Then 形式の集約テストフィクスチャ

## パッケージ構成(予定)

| パッケージ | 内容 |
|---|---|
| `@ts-es/core` | 集約、イベント、コマンドバス、メッセージング、Saga、Projection、各ストアの抽象 |
| `@ts-es/postgres` | PostgreSQL 実装(イベントストア、Outbox、スナップショット、Saga など) |
| `@ts-es/kafka` | Kafka 統合 |
| `@ts-es/otel` | OpenTelemetry によるメトリクスとトレーシング |
| `@ts-es/testing` | インメモリ実装とテストフィクスチャ |
| `examples/sample-app` | サンプルアプリ(SNS サービス) |

## 使い方(開発中)

失敗しうる関数は `raise: Raise<E>` を第1引数に取り、境界で `either` が `Result<E, A>` を返します。

```ts
import { type Aggregate, defineAggregate, either, ensure, type Raise } from '@ts-es/core';

type CounterCreated = { readonly type: 'CounterCreated'; readonly counterId: string };
type CounterIncremented = {
  readonly type: 'CounterIncremented';
  readonly counterId: string;
  readonly amount: number;
};
type CounterState = { readonly id: string; readonly value: number };
type InvalidAmount = { readonly type: 'InvalidAmount'; readonly amount: number };

const Counter = defineAggregate({
  type: 'Counter',
  initial: {
    event: 'CounterCreated',
    create: (event: CounterCreated): CounterState => ({ id: event.counterId, value: 0 }),
  },
  evolve: (state: CounterState, event: CounterIncremented): CounterState => ({
    ...state,
    value: state.value + event.amount,
  }),
});
type Counter = Aggregate<CounterState>; // 状態 + version

// コマンド: 集約と発行イベントのペア(Awe)を返す
const increment = (raise: Raise<InvalidAmount>, counter: Counter, amount: number) => {
  ensure(raise, amount > 0, () => ({ type: 'InvalidAmount', amount }));
  return Counter.emit(counter, { type: 'CounterIncremented', counterId: counter.id, amount });
};

const created = Counter.create({ type: 'CounterCreated', counterId: 'c-1' });
const result = either((raise: Raise<InvalidAmount>) => increment(raise, created.aggregate, 5));
// => { ok: true, value: { aggregate: { id: 'c-1', value: 5, version: 2 }, events: [...] } }

// 保存済みイベントからの再構築
Counter.reconstitute([...created.events, ...(result.ok ? result.value.events : [])]);
```

`raise` はシグナルを throw して処理を中断します。`either` のブロック内で `try/catch` を使う場合、自分が扱わない例外は再 throw してください。シグナルを握りつぶしてブロックが正常終了すると、`either` は誤用として例外を投げます。

## 開発

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm build && pnpm test
```

## Kotlin 版との違い

- KSP によるコード生成は移植せず、スキーマ駆動の API で置き換えます
- CDC(Debezium)、SQLite、iOS ターゲットは対象外です
- DB スキーマと JSON ペイロード形式は Kotlin 版に揃えますが、相互運用は保証しません

## 要件

- Node.js 26 以上
- pnpm

## ライセンス

MIT License
