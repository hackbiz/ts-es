// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/core/event/DomainEvent.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/core/event/SourcedEvent.kt / EventGroup.kt / FieldDefault.kt
import type { StandardSchemaV1 } from '@standard-schema/spec';

/**
 * ドメインイベント。`type` タグ付きの readonly なプレーンオブジェクト
 *
 * `type` はイベントの判別子であり、永続化識別子(EventStore に保存する eventType)でもある。
 */
export type DomainEvent = { readonly type: string };

/** イベントのペイロード(`type` を除くフィールド)のスキーマ。Standard Schema 準拠 */
export type EventSchema = StandardSchemaV1<unknown, object & { readonly type?: never }>;

/** イベントの定義 */
export type EventDefinition<T extends string = string, S extends EventSchema = EventSchema> = {
  /** 永続化に使う安定識別子。イベントの `type` になる */
  readonly type: T;
  /** 過去に保存で使われた識別子(リネーム移行用)。デシリアライズ時に `type` へ解決する */
  readonly aliases: readonly string[];
  /** ペイロードのスキーマ。デシリアライズ時の検証と変換に使う */
  readonly schema: S;
  /** 保存済みペイロードに無いフィールドの既定値(スキーマの入力の値で書く) */
  readonly defaults: Partial<StandardSchemaV1.InferInput<S>>;
};

/**
 * イベントを定義する
 *
 * ```ts
 * export const UserRegistered = defineEvent({
 *   type: 'user.registered',
 *   aliases: ['UserSignedUp'],
 *   schema: z.object({
 *     userId: z.string().transform((value) => UserId.unsafeFrom(value)),
 *     name: z.string(),
 *     plan: z.string(),
 *   }),
 *   defaults: { plan: 'FREE' },
 * });
 * export type UserRegistered = EventOf<typeof UserRegistered>;
 * ```
 *
 * - `type` は永続化識別子。公開後は変更せず、変更する場合は旧識別子を `aliases` に残す
 * - `schema` はペイロード(`type` を除くフィールド)を検証し、ドメインの値に変換する
 * - `defaults` は後から追加したフィールドの既定値。そのフィールドを持たない保存済みイベントを
 *   読むときに、スキーマの検証の前に補う
 */
export function defineEvent<const T extends string, S extends EventSchema>(definition: {
  readonly type: T;
  readonly aliases?: readonly string[];
  readonly schema: S;
  readonly defaults?: Partial<StandardSchemaV1.InferInput<S>>;
}): EventDefinition<T, S> {
  return {
    type: definition.type,
    aliases: definition.aliases ?? [],
    schema: definition.schema,
    defaults: definition.defaults ?? {},
  };
}

/** イベント定義(の共用体)からイベントの型を得る */
export type EventOf<D extends EventDefinition> =
  D extends EventDefinition<infer T, infer S>
    ? Simplify<{ readonly type: T } & Readonly<StandardSchemaV1.InferOutput<S>>>
    : never;

type Simplify<T> = { [K in keyof T]: T[K] } & {};
