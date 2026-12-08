# @ts-es/otel

OpenTelemetry のメトリクスとトレーシングで、イベントストア・スナップショットストア・Outbox Relay・コマンドバス・プロジェクション・Saga を計測します。`createEventSourcingFramework` の `metrics` / `tracing` に渡します。`@opentelemetry/api` は peer dependency です(SDK の初期化は利用者が行います)。

[ts-es](https://github.com/hackbiz/ts-es) の一部です。使い方は [README](https://github.com/hackbiz/ts-es#readme) とドキュメントを参照してください。

```sh
npm install @ts-es/core @ts-es/otel @opentelemetry/api
```

- [可観測性](https://github.com/hackbiz/ts-es/blob/main/docs/observability.md)

Node.js 26 以上、ESM のみです。

## ライセンス

MIT
