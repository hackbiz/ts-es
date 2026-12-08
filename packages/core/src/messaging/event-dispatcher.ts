// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/messaging/EventDispatcher.kt
import { expectedVersion } from '../aggregate/aggregate.ts';
import type { CommandResult } from '../command/command.ts';
import type { DomainError } from '../error/domain-error.ts';
import type { Raise } from '../error/raise.ts';
import type { EventMetadata } from '../event/envelope.ts';
import type { DomainEvent } from '../event/event.ts';
import type { AppendResult } from '../store/event-store.ts';

/**
 * イベントストアへの保存とイベントハンドラーへの配信を行う
 *
 * raise されるエラーは楽観ロック競合(`OptimisticLockError`)に加え、同期イベントハンドラーが
 * raise した任意の {@link DomainError} を含む。
 */
export interface EventDispatcher {
  /**
   * @param expectedVersion 期待するバージョン(イベント適用前の集約バージョン)
   * @param metadata イベントのメタデータ。省略時は実装が新しいメタデータを使う
   */
  dispatch(
    raise: Raise<DomainError>,
    aggregateId: string,
    aggregateType: string,
    events: readonly DomainEvent[],
    expectedVersion: number,
    metadata?: EventMetadata,
  ): Promise<AppendResult>;
}

/**
 * コマンドの戻り値(`Awe`)をそのままディスパッチする
 *
 * aggregateId / aggregateType / expectedVersion を Awe から導出するため、集約タイプの文字列や
 * `version - events.length` を手で書かずに済む:
 *
 * ```ts
 * const result = release(registration);
 * await dispatchAwe(raise, eventDispatcher, result, asCausationMetadata(envelope));
 * ```
 */
export function dispatchAwe(
  raise: Raise<DomainError>,
  dispatcher: EventDispatcher,
  awe: CommandResult,
  metadata?: EventMetadata,
): Promise<AppendResult> {
  return dispatcher.dispatch(
    raise,
    awe.aggregate.id,
    awe.aggregateType,
    awe.events,
    expectedVersion(awe),
    metadata,
  );
}
