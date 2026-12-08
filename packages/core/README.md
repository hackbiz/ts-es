# @ts-es/core

イベントソーシング + DDD のコア。集約・イベント・値オブジェクト・エラー処理(`Raise` / `Result`)、コマンドバス、メッセージング(Outbox Relay・EventConsumer)、Saga、プロジェクション、各ストアの抽象を提供します。実行時の依存は `@standard-schema/spec` だけです。

[ts-es](https://github.com/hackbiz/ts-es) の一部です。使い方は [README](https://github.com/hackbiz/ts-es#readme) とドキュメントを参照してください。

```sh
npm install @ts-es/core
```

- [集約・イベント・値オブジェクト](https://github.com/hackbiz/ts-es/blob/main/docs/domain-modeling.md)
- [コマンドバス](https://github.com/hackbiz/ts-es/blob/main/docs/command-bus.md)
- [メッセージング](https://github.com/hackbiz/ts-es/blob/main/docs/messaging.md)
- [Saga とプロジェクション](https://github.com/hackbiz/ts-es/blob/main/docs/saga-projection.md)
- [イベントバージョニング](https://github.com/hackbiz/ts-es/blob/main/docs/versioning.md)

Node.js 26 以上、ESM のみです。

## ライセンス

MIT
