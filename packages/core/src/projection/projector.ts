// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/projection/Projector.kt
// (MultiEventProjector は移植しない。イベントの `type` で分岐すれば同じことができる)
import type { DomainEvent } from '../event/event.ts';
import type { StoredEvent } from '../store/event-store.ts';

/**
 * イベントからリードモデルを更新する Projector
 *
 * 値は {@link defineProjector} で作る。
 */
export interface Projector<E extends DomainEvent = DomainEvent> {
  /** Projector の一意な識別子 */
  readonly projectorId: string;
  /** 処理するイベントの `type` */
  readonly handledEventTypes: ReadonlySet<string>;
  /** イベントを投影する */
  project(event: E): Promise<void>;
  /** このイベントを処理できるかどうか */
  canHandle(event: DomainEvent): boolean;
  /** 投影をリセットする(リビルドの前に呼ばれる) */
  reset(): Promise<void>;
}

/**
 * Projector を作る
 *
 * `canHandle` を省略すると `handledEventTypes` にイベントの `type` が含まれるかで判定し、
 * `reset` を省略すると何もしない(移植元のインターフェースのデフォルトメソッド)。
 */
export function defineProjector<E extends DomainEvent>(definition: {
  readonly projectorId: string;
  readonly handledEventTypes: readonly E['type'][];
  readonly project: (event: E) => Promise<void>;
  readonly canHandle?: (event: DomainEvent) => boolean;
  readonly reset?: () => Promise<void>;
}): Projector<E> {
  const handledEventTypes: ReadonlySet<string> = new Set(definition.handledEventTypes);
  return {
    projectorId: definition.projectorId,
    handledEventTypes,
    project: definition.project,
    canHandle: definition.canHandle ?? ((event) => handledEventTypes.has(event.type)),
    reset: definition.reset ?? (async () => {}),
  };
}

/**
 * 保存されたイベント({@link StoredEvent})をデシリアライズせずに処理する Projector
 *
 * `ProjectionManager` が使う。値は {@link defineStoredEventProjector} で作る。
 */
export interface StoredEventProjector {
  /** Projector の一意な識別子 */
  readonly projectorId: string;
  /**
   * 処理するイベントタイプ(永続化識別子)
   *
   * 空なら何も処理しない({@link Projector} と同じ意味)。すべてのイベントを処理する場合は
   * `canHandle` で true を返すこと。
   */
  readonly handledEventTypes: ReadonlySet<string>;
  /** イベントを投影する */
  project(event: StoredEvent): Promise<void>;
  /** このイベントを処理できるかどうか */
  canHandle(event: StoredEvent): boolean;
  /** 投影をリセットする(リビルドの前に呼ばれる) */
  reset(): Promise<void>;
}

/**
 * StoredEventProjector を作る
 *
 * ```ts
 * const userProjector = defineStoredEventProjector({
 *   projectorId: 'UserProjector',
 *   handledEventTypes: ['user.registered'],
 *   project: async (event) => { … },
 *   reset: async () => { await deleteAllUsers(); },
 * });
 * ```
 *
 * `canHandle` を省略すると `handledEventTypes` にイベントの eventType が含まれるかで判定し、
 * `reset` を省略すると何もしない(移植元のインターフェースのデフォルトメソッド)。
 */
export function defineStoredEventProjector(definition: {
  readonly projectorId: string;
  readonly handledEventTypes: readonly string[];
  readonly project: (event: StoredEvent) => Promise<void>;
  readonly canHandle?: (event: StoredEvent) => boolean;
  readonly reset?: () => Promise<void>;
}): StoredEventProjector {
  const handledEventTypes: ReadonlySet<string> = new Set(definition.handledEventTypes);
  return {
    projectorId: definition.projectorId,
    handledEventTypes,
    project: definition.project,
    canHandle: definition.canHandle ?? ((event) => handledEventTypes.has(event.eventType)),
    reset: definition.reset ?? (async () => {}),
  };
}
