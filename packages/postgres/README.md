# @ts-es/postgres

`@ts-es/core` の PostgreSQL 実装(イベントストア・スナップショット・Outbox・プロジェクションのチェックポイント・Saga・コマンドの冪等性)と、トランザクショナルなイベントディスパッチャー、フレームワークの配線(`createEventSourcingFramework`)を提供します。DB クライアントは [node-postgres](https://node-postgres.com/)(`pg`、peer dependency)です。スキーマはマイグレーション SQL `@ts-es/postgres/migrations/V1__es_baseline.sql` で作ります。

[ts-es](https://github.com/hackbiz/ts-es) の一部です。使い方は [README](https://github.com/hackbiz/ts-es#readme) とドキュメントを参照してください。

```sh
npm install @ts-es/core @ts-es/postgres pg
```

- [PostgreSQL とスキーマ管理](https://github.com/hackbiz/ts-es/blob/main/docs/postgres.md)
- [フレームワークの配線](https://github.com/hackbiz/ts-es/blob/main/docs/framework-config.md)

Node.js 26 以上、ESM のみです。

## ライセンス

MIT
