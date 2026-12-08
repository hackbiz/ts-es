// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/store/SnapshotAwareRepository.kt
import { type Aggregate, type Awe, expectedVersion } from '../aggregate/aggregate.ts';
import type { EventStoreError, OptimisticLockError } from '../error/domain-error.ts';
import { either, isRaiseSignal, type Raise } from '../error/raise.ts';
import { eventEnvelope } from '../event/envelope.ts';
import type { DomainEvent } from '../event/event.ts';
import { errorMessage, type Logger } from '../logger.ts';
import type { AppendResult } from '../store/event-store.ts';
import type { SnapshotHandler } from '../store/snapshot/snapshot-handler.ts';
import { type SnapshotRequestStore, snapshotRequest } from '../store/snapshot/snapshot-request.ts';
import {
  type AggregateSnapshot,
  aggregateSnapshot,
  type SnapshotStore,
} from '../store/snapshot-store.ts';
import { neverSnapshotStrategy, type SnapshotStrategy } from '../store/snapshot-strategy.ts';
import {
  createTimeTravelRepository,
  type EventSourcedRepository,
  eventDeserializer,
  type RepositoryOptions,
  type TimeTravelRepository,
} from './repository.ts';

/**
 * スナップショット対応リポジトリ
 *
 * {@link SnapshotHandler} でもあるため、そのまま {@link SnapshotWorker} に登録できる。
 *
 * @typeParam A 集約
 * @typeParam E 集約のイベント(初期化イベントを含む)
 */
export interface SnapshotAwareRepository<A, E extends DomainEvent, ID extends string = string>
  extends EventSourcedRepository<A, ID>,
    TimeTravelRepository<A, ID>,
    SnapshotHandler {
  /**
   * コマンドの結果(集約と発行したイベント)を保存する
   *
   * 期待バージョンは {@link expectedVersion} で求める。保存後、スナップショット戦略が
   * 必要と判定すればスナップショットのリクエストを記録する(生成は {@link SnapshotWorker} が
   * 非同期に行う)。リクエストの記録に失敗してもイベントの保存は成功として扱う。
   */
  save(raise: Raise<OptimisticLockError>, awe: Awe<A, E>): Promise<AppendResult>;
}

/** {@link createSnapshotAwareRepository} の構成 */
export type SnapshotAwareRepositoryOptions<
  S extends { readonly id: string },
  I extends DomainEvent,
  E extends DomainEvent,
> = RepositoryOptions<S, I, E> & {
  /** スナップショットストア。省略するとスナップショットを使わない */
  readonly snapshotStore?: SnapshotStore;
  /** スナップショットリクエストストア。省略するとリクエストを記録しない */
  readonly snapshotRequestStore?: SnapshotRequestStore;
  /** スナップショット取得戦略(既定は {@link neverSnapshotStrategy}) */
  readonly snapshotStrategy?: SnapshotStrategy<Aggregate<S>>;
  /** 握りつぶす失敗のログの出力先(既定は `console`) */
  readonly logger?: Logger;
};

/**
 * スナップショットを活用するリポジトリを作る
 *
 * ```ts
 * const userRepository = createSnapshotAwareRepository({
 *   eventStore,
 *   serializer,
 *   aggregate: User,
 *   snapshotStore,
 *   snapshotRequestStore,
 *   snapshotStrategy: eventCountSnapshotStrategy({ eventCountThreshold: 100 }),
 * });
 * ```
 *
 * - `findById` はスナップショットがあれば、そのバージョンより後のイベントだけを適用して復元する。
 *   スナップショットを読めなければ警告を出し、全イベントから復元する
 * - タイムトラベル(`findByIdAt` / `findByIdAtVersion`)は正確性のためスナップショットを使わない
 * - スナップショットの集約タイプは集約の定義の `type`
 */
export function createSnapshotAwareRepository<
  S extends { readonly id: string },
  I extends DomainEvent,
  E extends DomainEvent,
>(
  options: SnapshotAwareRepositoryOptions<S, I, E>,
): SnapshotAwareRepository<Aggregate<S>, I | E, S['id']> {
  const {
    eventStore,
    aggregate,
    snapshotStore,
    snapshotRequestStore,
    snapshotStrategy = neverSnapshotStrategy,
    logger = console,
  } = options;
  const aggregateType = aggregate.type;
  const deserialize = eventDeserializer<I, E>(options.serializer);

  const loadSnapshot = async (
    aggregateId: string,
  ): Promise<AggregateSnapshot<unknown> | undefined> => {
    if (snapshotStore === undefined) return undefined;
    try {
      return await snapshotStore.load(aggregateId, aggregateType);
    } catch (error) {
      if (isRaiseSignal(error)) throw error;
      logger.warn(
        `Failed to load snapshot for ${aggregateType}/${aggregateId}: ${errorMessage(error)}`,
      );
      return undefined;
    }
  };

  const findById = async (
    raise: Raise<EventStoreError>,
    id: S['id'],
  ): Promise<Aggregate<S> | undefined> => {
    const snapshot = await loadSnapshot(id);
    const events = (await eventStore.findByAggregateId(id, snapshot?.version ?? 0)).map((stored) =>
      deserialize(raise, stored),
    );
    if (snapshot === undefined) return aggregate.reconstitute(events);
    // このリポジトリの集約タイプで保存されたスナップショットなので、状態はこの集約。
    // スナップショットより後のイベントは初期化後のイベント(E)
    return aggregate.emit(snapshot.state as Aggregate<S>, ...(events as readonly E[])).aggregate;
  };

  /** スナップショット以降のイベント数を求め、戦略が必要と判定すればリクエストを記録する */
  const recordSnapshotRequestIfNeeded = async (saved: Aggregate<S>, currentVersion: number) => {
    if (snapshotRequestStore === undefined || snapshotStore === undefined) return;
    const aggregateId = saved.id;

    let snapshotVersion: number | undefined;
    try {
      // 集約の状態は不要なので、バージョンだけを読む
      snapshotVersion = await snapshotStore.loadVersion(aggregateId, aggregateType);
    } catch (error) {
      if (isRaiseSignal(error)) throw error;
      // 判定に失敗した場合はスナップショットなしとして続ける
      logger.warn(
        `Failed to load snapshot version for ${aggregateType}/${aggregateId}: ${errorMessage(error)}`,
      );
    }

    const shouldTakeSnapshot = snapshotStrategy.shouldTakeSnapshot({
      aggregateType,
      aggregate: saved,
      currentVersion,
      eventsSinceSnapshot: currentVersion - (snapshotVersion ?? 0),
    });
    if (!shouldTakeSnapshot) return;

    try {
      await snapshotRequestStore.save(
        snapshotRequest({ aggregateId, aggregateType, aggregateVersion: currentVersion }),
      );
    } catch (error) {
      if (isRaiseSignal(error)) throw error;
      logger.error(
        `Failed to record snapshot request for ${aggregateType}/${aggregateId}: ${errorMessage(error)}`,
      );
    }
  };

  const timeTravel = createTimeTravelRepository(options);

  return {
    aggregateType,
    findById,
    exists: async (raise, id) => (await findById(raise, id)) !== undefined,
    findByIdAt: timeTravel.findByIdAt,
    findByIdAtVersion: timeTravel.findByIdAtVersion,

    save: async (raise, awe) => {
      const aggregateId = awe.aggregate.id;
      const result = await eventStore.append(
        raise,
        aggregateId,
        aggregateType,
        awe.events.map((payload) => eventEnvelope({ payload, aggregateId, aggregateType })),
        expectedVersion(awe),
      );
      await recordSnapshotRequestIfNeeded(awe.aggregate, result.newVersion);
      return result;
    },

    // 復元の失敗(EventStoreError)はインフラ境界であるここで例外に変換し、
    // ワーカーのリトライと失敗の記録に乗せる
    generateSnapshot: async (aggregateId) => {
      // ワーカーが渡す ID は、このリポジトリが保存した集約の ID
      const id = aggregateId as S['id'];
      const result = await either((raise: Raise<EventStoreError>) => findById(raise, id));
      if (!result.ok) {
        throw new Error(
          `スナップショット生成のための集約復元に失敗しました: ${result.error.message}`,
          { cause: result.error },
        );
      }
      const restored = result.value;
      if (restored === undefined) return undefined;
      return aggregateSnapshot({
        aggregateId,
        aggregateType,
        version: restored.version,
        state: restored,
      });
    },
  };
}
