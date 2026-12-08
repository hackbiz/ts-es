# リリース手順

`@ts-es/core` / `@ts-es/postgres` / `@ts-es/kafka` / `@ts-es/otel` / `@ts-es/testing` を npm に公開する手順です。`examples/*` は private で公開しません。

## バージョニング

[セマンティックバージョニング](https://semver.org/lang/ja/) に従い、5 つのパッケージのバージョンを揃えます。`0.x.y` の間は破壊的変更があり得ます。

## 公開の設定

- 各パッケージの `package.json` の `publishConfig` で `access: public` と `provenance: true` を指定しています。公開は GitHub Actions(`.github/workflows/release.yml`)から行い、npm の provenance(どのコミット・ワークフローからビルドしたかの証明)を付けます
- 公開物は `dist`(JavaScript と型定義)・`src`(source map と declaration map の参照先)・README・LICENSE です。`@ts-es/postgres` はマイグレーション SQL(`migrations`)も含みます
- パッケージ間の依存(`workspace:*`)は、`pnpm publish` が公開時に実際のバージョンへ書き換えます
- 公開物の構成は `test/package-manifests.test.ts`(マニフェストと `pnpm pack` の中身の検証)で CI ごとに確かめています。手元では `pnpm -r --filter './packages/*' pack --dry-run` で中身を確認できます

## 手順

1. 5 つのパッケージの `version` を上げる(例: `0.1.0` → `0.2.0`)
2. コミットしてタグを作る
3. タグを push すると、`release.yml` が lint → typecheck → build → test の後に `pnpm -r publish` を実行する

```sh
git commit -am "chore: release v0.2.0"
git tag v0.2.0
git push origin main --tags
```

- 認証は npm の Trusted Publishing(各パッケージの設定で、このリポジトリの `release.yml` を信頼する)を推奨します。設定しない場合は、公開権限のある npm のトークンをリポジトリの Secrets に `NPM_TOKEN` として登録します
- `pnpm -r publish` は private なパッケージ(ルートと `examples/*`)を公開しません
- `release.yml` はタグとパッケージのバージョンが一致しない場合に失敗します
