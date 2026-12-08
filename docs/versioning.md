# イベントバージョニング

保存済みイベントを壊さずにスキーマを進化させる方法は 3 つあります。

| 変更 | 対応 |
|---|---|
| イベントのリネーム | `type` を新しい識別子にし、旧識別子を `aliases` に残す(最初から安定識別子を `type` にしておけば不要) |
| 省略可能なフィールドの追加 | スキーマで省略可能にする(`memo: z.string().optional()`) |
| 必須フィールドの追加 | `defaults` で既定値を与える。保存データから値を導く場合はアップキャスターを使う |

アップキャスターは保存済みのペイロード(JSON)を新しいバージョンへ変換します。シリアライザを `createVersionedEventSerializer` で包むと、新しいイベントは最新の schemaVersion で保存され、古いイベントは読み出し時に一度だけアップキャストされます。

```ts
import {
  createEventSerializer,
  createEventUpcasterChain,
  createVersionedEventSerializer,
  jsonObjectUpcaster,
} from '@ts-es/core';

const chain = createEventUpcasterChain([
  // v1 の { counterId, value } を v2 の { counterId, amount } に変換する。
  // アップキャスターは現在の type で登録する(aliases で保存されたイベントにも適用される)
  jsonObjectUpcaster({
    eventType: 'CounterIncremented',
    fromVersion: 1,
    toVersion: 2,
    upcast: ({ value, ...rest }) => ({ ...rest, amount: value ?? 1 }),
  }),
]);
const serializer = createVersionedEventSerializer(
  createEventSerializer([CounterCreated, CounterIncremented]),
  chain,
);
```

- 文字列で変換する `EventUpcaster`(`{ eventType, fromVersion, toVersion, upcast(oldPayload) }`)も書けます。v1 → v2 → v3 のように連鎖でき、途中のバージョンが欠けていれば読み出し時に例外になります
- 最新バージョンを明示する場合は `createEventUpcasterChain(upcasters, { currentVersions: { CounterCreated: 3 } })` とします

- 保存済みの eventType は `aliases` で現在の `type` に解決してからアップキャスターを照会します。schemaVersion が最新でない場合だけアップキャストします
- チェインの不正な登録(`fromVersion >= toVersion`、同じイベントタイプとバージョンの重複)は構築時に例外です
- 3 つのシナリオ(リネーム・省略可能なフィールドの追加・必須フィールドの追加)は `packages/postgres/test/schema-evolution.test.ts` で PostgreSQL に保存したイベントを使って検証しています
