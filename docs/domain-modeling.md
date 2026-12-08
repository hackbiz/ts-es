# 集約・イベント・値オブジェクト

ドメイン層の部品(集約 ID、値オブジェクト、イベント、集約、ドメインエラー)の定義のしかたです。移植元の KSP によるコード生成(`@SourcedEvent` / `@EventGroup` / `@StringValue` / `@Value`)は、スキーマ駆動の API で置き換えています。

## エラー処理: Raise と Result

失敗しうる関数は `raise: Raise<E>` を第1引数に取り、境界で `either` が `Result<E, A>`(`{ ok: true, value } | { ok: false, error }`)を返します。ビジネスロジックでは例外を投げません。

```ts
import { type DomainError, either, ensure, ensureNotNull, type Raise } from '@ts-es/core';

type UserNotFound = { readonly type: 'UserNotFound'; readonly userId: UserId };
type UserAlreadyWithdrawn = { readonly type: 'UserAlreadyWithdrawn'; readonly userId: UserId };

const withdraw = (raise: Raise<UserAlreadyWithdrawn>, user: User) => {
  ensure(raise, !user.isWithdrawn, () => ({ type: 'UserAlreadyWithdrawn', userId: user.id }));
  return User.emit(user, { type: 'UserWithdrawn', userId: user.id, email: user.email });
};

const result = await either(async (raise: Raise<DomainError>) => {
  const user = ensureNotNull(raise, await users.findById(raise, userId), (): UserNotFound => ({
    type: 'UserNotFound',
    userId,
  }));
  return withdraw(raise, user);
});
// => Result<DomainError, Awe<User, UserEvent>>
```

- エラーは `type` タグ付きの readonly なオブジェクト(判別共用体)です。`DomainError` は `{ readonly type: string }` です
- `Raise<E>` は `E` について反変です(`Raise<DomainError>` は `Raise<UserAlreadyWithdrawn>` として渡せます)
- `either` はブロックが Promise を返すと `Promise<Result<E, A>>` を返します
- `raise` はシグナルを throw して処理を中断します。`either` のブロック内で `try/catch` を使う場合、自分が扱わない例外は再 throw してください。シグナルを握りつぶしてブロックが正常終了すると、`either` は誤用として例外を投げます。回復したい場合は内側で `either` を使い、`Result` で分岐します

## 集約 ID と値オブジェクト

```ts
import { type AggregateId, defineAggregateId, stringValue, type Value, value } from '@ts-es/core';

export const UserId = defineAggregateId('UserId');
export type UserId = AggregateId<'UserId'>;

export const Email = stringValue('Email', { pattern: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,6}' });
export type Email = Value<'Email', string>;

export const DiaryTitle = stringValue('DiaryTitle', { minLength: 1, maxLength: 100, notBlank: true, trim: true });
export type DiaryTitle = Value<'DiaryTitle', string>;

export const Bio = stringValue('Bio', { empty: true }); // 検証なし。Bio.empty() を持つ
export type Bio = Value<'Bio', string>;

export const Money = value('Money', {
  validate: (amount: number) => (amount < 0 ? `金額は負の値にできません: ${amount}` : undefined),
});
export type Money = Value<'Money', number>;

UserId.generate(); // UUIDv7
UserId.create(raise, input); // 形式が不正なら InvalidAggregateIdFormat
Email.create(raise, input); // 検証に失敗したら { type: 'InvalidEmail', reason }
Email.unsafeFrom('a@example.com'); // 検証済みの値(保存済みデータの復元やテスト)
```

- 集約 ID は小文字の UUID 文字列にブランドを付けた型で、名前が異なる ID どうしは代入できません
- `stringValue` の検証は trim → notBlank → 文字数 → pattern の順です。検証条件がひとつもなければ `create` は `raise` を取りません
- `pattern` は値全体に一致させます(`^` / `$` は不要です)

## イベント

イベントは `defineEvent({ type, aliases?, schema, defaults? })` で定義し、型は `EventOf<typeof X>` で得ます。`schema` は [Standard Schema](https://standardschema.dev/) 準拠(zod、Valibot、ArkType など)で、ペイロード(`type` を除くフィールド)の検証と変換を担います。

```ts
import { createEventSerializer, defineEvent, type EventOf } from '@ts-es/core';
import { z } from 'zod';

const userId = z.string().transform(UserId.unsafeFrom);
const email = z.string().transform(Email.unsafeFrom);

// type は判別子であり永続化識別子でもある。最初から安定識別子にしておけば、定義名を変えても保存済みイベントを読める
export const UserRegistered = defineEvent({
  type: 'user.registered',
  schema: z.object({ userId, email, name: z.string().transform(UserName.unsafeFrom) }),
});
export type UserRegistered = EventOf<typeof UserRegistered>;

export const UserWithdrawn = defineEvent({ type: 'UserWithdrawn', schema: z.object({ userId, email }) });
export type UserWithdrawn = EventOf<typeof UserWithdrawn>;

export type UserEvent = UserRegistered | UserWithdrawn;

// シリアライザ。ペイロードは type を除いた JSON(Kotlin 版と同じ形)。識別子の重複は構築時に例外
export const eventSerializer = createEventSerializer([UserRegistered, UserWithdrawn]);
```

- 保存済みのペイロードは検証済みなので、スキーマでは値オブジェクトを `unsafeFrom` で復元します
- 旧識別子は `aliases` に残します。スキーマの進化は [イベントバージョニング](versioning.md) を参照してください

## 集約

集約はクラス継承ではなく、イミュータブルなオブジェクトと関数です。

失敗しうる関数は `raise: Raise<E>` を第1引数に取り、境界で `either` が `Result<E, A>` を返します。イベントのペイロードは [Standard Schema](https://standardschema.dev/) 準拠のスキーマ(zod、Valibot、ArkType など)で定義します。

```ts
import { z } from 'zod';
import {
  type Aggregate,
  type AggregateId,
  andThen,
  createEventSerializer,
  createEventSourcedRepository,
  defineAggregate,
  defineAggregateId,
  defineEvent,
  either,
  ensure,
  type EventOf,
  type Raise,
} from '@ts-es/core';

const CounterId = defineAggregateId('CounterId');
type CounterId = AggregateId<'CounterId'>;
const counterId = z.string().transform((value) => CounterId.unsafeFrom(value));

// type はイベントの判別子であり、永続化識別子でもある
const CounterCreated = defineEvent({ type: 'CounterCreated', schema: z.object({ counterId }) });
type CounterCreated = EventOf<typeof CounterCreated>;
const CounterIncremented = defineEvent({
  type: 'CounterIncremented',
  schema: z.object({ counterId, amount: z.number() }),
});
type CounterIncremented = EventOf<typeof CounterIncremented>;

type CounterState = { readonly id: CounterId; readonly value: number };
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

const id = CounterId.generate();
const result = either((raise: Raise<InvalidAmount>) =>
  andThen(Counter.create({ type: 'CounterCreated', counterId: id }), (counter) =>
    increment(raise, counter, 5),
  ),
);
// => { ok: true, value: { aggregateType: 'Counter', aggregate: { id, value: 5, version: 2 }, events: [...] } }

// 保存済みイベントからの再構築(eventStore は EventStore の実装)
const serializer = createEventSerializer([CounterCreated, CounterIncremented]);
const repository = createEventSourcedRepository({ eventStore, serializer, aggregate: Counter });
const found = await either((raise) => repository.findById(raise, id));
// => Result<EventStoreError, Counter | undefined>
```

- `initial` は初期化イベントから状態を作り、`evolve` は初期化後のイベントを状態に適用する純粋関数です。`version` はフレームワークが管理し、状態には含められません
- `create` / `emit` は 1 イベントごとに version を 1 進めた集約と発行したイベントの組(`Awe`)を返します。条件付きの発行は `emitIf(aggregate, condition, build)`、直前の状態からイベントを作る場合は `emitAll(aggregate, build)` を使います
- 複数のコマンドは `andThen(awe, (aggregate) => nextAwe)` で連鎖し、イベントを結合します(後段の結果だけを返して前段のイベントを失うミスを防ぎます)
- 保存時の楽観ロックには `expectedVersion(awe)` を使います(コマンドバスや `dispatchAwe` が自動で使うため、通常は手で計算しません)
