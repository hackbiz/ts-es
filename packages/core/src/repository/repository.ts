// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/core/repository/Repository.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/core/repository/TimeTravelRepository.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/core/repository/DefaultEventSourcedRepository.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/core/repository/DefaultTimeTravelRepository.kt
import type { Aggregate, AggregateDefinition } from '../aggregate/aggregate.ts';
import type { EventStoreError } from '../error/domain-error.ts';
import { isRaiseSignal, type Raise } from '../error/raise.ts';
import type { DomainEvent } from '../event/event.ts';
import type { EventSerializer } from '../store/event-serializer.ts';
import type { EventStore, StoredEvent } from '../store/event-store.ts';

/**
 * イベントソーシング集約のリポジトリ
 *
 * 保存済みイベントのデシリアライズ失敗は `DeserializationError` として raise される
 * (不完全な履歴からの静かな復元は行わない)。
 */
export interface EventSourcedRepository<A, ID extends string = string> {
  /** IDで集約を検索する。イベントがなければ undefined */
  findById(raise: Raise<EventStoreError>, id: ID): Promise<A | undefined>;
  /** 集約が存在するか確認する */
  exists(raise: Raise<EventStoreError>, id: ID): Promise<boolean>;
}

/** タイムトラベル(特定時点の集約状態の復元)をサポートするリポジトリ */
export interface TimeTravelRepository<A, ID extends string = string> {
  /** 指定時刻の集約状態を復元する */
  findByIdAt(raise: Raise<EventStoreError>, id: ID, asOf: Date): Promise<A | undefined>;
  /** 指定バージョンの集約状態を復元する */
  findByIdAtVersion(raise: Raise<EventStoreError>, id: ID, version: number): Promise<A | undefined>;
}

/** リポジトリの構成。集約の状態は `id` を持たなければならない */
export type RepositoryOptions<
  S extends { readonly id: string },
  I extends DomainEvent,
  E extends DomainEvent,
> = {
  readonly eventStore: EventStore;
  readonly serializer: EventSerializer;
  readonly aggregate: AggregateDefinition<string, S, I, E>;
};

/**
 * EventStore と EventSerializer から集約を復元するリポジトリを作る
 *
 * 独自のメソッドが必要な場合は、返したオブジェクトに追加して組み立てる:
 *
 * ```ts
 * const userRepository = {
 *   ...createEventSourcedRepository({ eventStore, serializer, aggregate: User }),
 *   findByEmail: (email: Email) => ...,
 * };
 * ```
 */
export function createEventSourcedRepository<
  S extends { readonly id: string },
  I extends DomainEvent,
  E extends DomainEvent,
>(options: RepositoryOptions<S, I, E>): EventSourcedRepository<Aggregate<S>, S['id']> {
  const { eventStore } = options;
  const load = loader(options);
  const findById = (raise: Raise<EventStoreError>, id: S['id']) =>
    load(raise, eventStore.findByAggregateId(id));
  return {
    findById,
    exists: async (raise, id) => (await findById(raise, id)) !== undefined,
  };
}

/** {@link createEventSourcedRepository} にタイムトラベル機能を加えたリポジトリを作る */
export function createTimeTravelRepository<
  S extends { readonly id: string },
  I extends DomainEvent,
  E extends DomainEvent,
>(
  options: RepositoryOptions<S, I, E>,
): EventSourcedRepository<Aggregate<S>, S['id']> & TimeTravelRepository<Aggregate<S>, S['id']> {
  const { eventStore } = options;
  const load = loader(options);
  return {
    ...createEventSourcedRepository(options),
    findByIdAt: (raise, id, asOf) => load(raise, eventStore.findByAggregateIdUntil(id, asOf)),
    findByIdAtVersion: (raise, id, version) =>
      load(raise, eventStore.findByAggregateIdUntilVersion(id, version)),
  };
}

/**
 * 保存済みイベントを集約のイベントにデシリアライズする関数を作る(公開しない)
 *
 * 失敗したら DeserializationError を raise する。失敗を黙ってスキップすると不完全な履歴から
 * 誤った集約状態が復元され、version のずれによる恒久的な楽観ロック失敗にもつながる。
 */
export function eventDeserializer<I extends DomainEvent, E extends DomainEvent>(
  serializer: EventSerializer,
) {
  return (raise: Raise<EventStoreError>, stored: StoredEvent): I | E => {
    try {
      // 集約のイベントストリームにはその集約のイベント(I | E)だけが保存されている
      return serializer.deserialize(stored.payload, stored.eventType, stored.schemaVersion) as
        | I
        | E;
    } catch (cause) {
      if (isRaiseSignal(cause)) throw cause;
      return raise({
        type: 'DeserializationError',
        message: `イベントのデシリアライズに失敗しました: ${cause instanceof Error ? cause.message : String(cause)}`,
        eventType: stored.eventType,
        eventId: stored.eventId,
        schemaVersion: stored.schemaVersion,
        cause,
      });
    }
  };
}

function loader<S extends { readonly id: string }, I extends DomainEvent, E extends DomainEvent>({
  serializer,
  aggregate,
}: RepositoryOptions<S, I, E>) {
  /** 保存済みイベントをデシリアライズして集約を復元する。1件でも失敗したら DeserializationError を raise する */
  const deserialize = eventDeserializer<I, E>(serializer);

  return async (
    raise: Raise<EventStoreError>,
    storedEvents: Promise<readonly StoredEvent[]>,
  ): Promise<Aggregate<S> | undefined> =>
    aggregate.reconstitute((await storedEvents).map((stored) => deserialize(raise, stored)));
}
