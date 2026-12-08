# @ts-es/testing

集約の Given-When-Then 形式のテストフィクスチャ(`aggregateFixture`)と、各ストアのインメモリ実装、Testcontainers を使う統合テストの Docker ガード(`dockerTestsEnabled`)を提供します。検証の失敗は `node:assert` の `AssertionError` で通知するため、テストランナーを問いません。

[ts-es](https://github.com/hackbiz/ts-es) の一部です。使い方は [README](https://github.com/hackbiz/ts-es#readme) とドキュメントを参照してください。

```sh
npm install -D @ts-es/testing
```

- [テスト](https://github.com/hackbiz/ts-es/blob/main/docs/testing.md)

Node.js 26 以上、ESM のみです。

## ライセンス

MIT
