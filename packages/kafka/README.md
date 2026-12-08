# @ts-es/kafka

`@ts-es/core` の `EventPublisher` / `EventSubscriber` の Kafka 実装です。クライアントは [@platformatic/kafka](https://github.com/platformatic/kafka) を使います。Outbox Relay の配信先と EventConsumer の購読元にそのまま渡せます。

[ts-es](https://github.com/hackbiz/ts-es) の一部です。使い方は [README](https://github.com/hackbiz/ts-es#readme) とドキュメントを参照してください。

```sh
npm install @ts-es/core @ts-es/kafka
```

- [メッセージング](https://github.com/hackbiz/ts-es/blob/main/docs/messaging.md)

Node.js 26 以上、ESM のみです。

## ライセンス

MIT
