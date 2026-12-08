// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/messaging/EventHandler.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/messaging/EventHandlerDsl.kt
import type { DomainError } from '../error/domain-error.ts';
import type { Raise } from '../error/raise.ts';
import type { EventEnvelope } from '../event/envelope.ts';
import type { DomainEvent } from '../event/event.ts';

/** 同期イベントハンドラー */
export interface EventHandler<E extends DomainEvent = DomainEvent> {
  /**
   * イベントを処理する
   *
   * 失敗は {@link DomainError} として raise する。同期ディスパッチでは raise すると
   * イベント保存のトランザクション全体がロールバックされる。
   */
  handle(raise: Raise<DomainError>, envelope: EventEnvelope<E>): Promise<void>;
  /** このハンドラーがイベントを処理できるかどうか */
  canHandle(event: DomainEvent): boolean;
}

type EventOfType<E extends DomainEvent, T extends E['type']> = Extract<E, { readonly type: T }>;

/** {@link eventHandler} のビルダー */
export type EventHandlerBuilder<E extends DomainEvent> = {
  /** イベントの `type` にハンドラーを登録する。エンベロープ(occurredAt, metadata など)も受け取る */
  on<T extends E['type']>(
    type: T,
    handler: (
      raise: Raise<DomainError>,
      event: EventOfType<E, T>,
      envelope: EventEnvelope<EventOfType<E, T>>,
    ) => void | Promise<void>,
  ): void;
  /** イベントの `type` にハンドラーを登録する。イベントのみが必要な場合の簡略版 */
  onEvent<T extends E['type']>(
    type: T,
    handler: (raise: Raise<DomainError>, event: EventOfType<E, T>) => void | Promise<void>,
  ): void;
};

/**
 * イベントの `type` ごとにハンドラーを登録して {@link EventHandler} を作る
 *
 * ```ts
 * const userUpdater = eventHandler<UserEvent>(({ on, onEvent }) => {
 *   on('UserRegistered', async (raise, event, envelope) => {
 *     await insertUser(event, envelope.occurredAt);
 *   });
 *   onEvent('UserInfoUpdated', async (raise, event) => {
 *     await updateUser(event);
 *   });
 * });
 * ```
 *
 * - 登録していない `type` のイベントは無視する(`canHandle` は false)
 * - 同じ `type` を重複して登録すると例外を投げる(構成の誤りのため)
 *
 * プロセスマネージャー等の複雑なケースでは {@link EventHandler} を直接実装すること。
 */
export function eventHandler<E extends DomainEvent>(
  build: (builder: EventHandlerBuilder<E>) => void,
): EventHandler<E> {
  type Handler = (
    raise: Raise<DomainError>,
    event: E,
    envelope: EventEnvelope<E>,
  ) => void | Promise<void>;
  const handlers = new Map<string, Handler>();

  const on: EventHandlerBuilder<E>['on'] = (type, handler) => {
    if (handlers.has(type)) {
      throw new Error(`イベントタイプ ${type} のハンドラーは既に登録されています`);
    }
    // type をキーに登録し、同じ type のイベントにだけ呼ぶため、イベントとエンベロープの型を戻してよい
    handlers.set(type, handler as Handler);
  };
  build({ on, onEvent: (type, handler) => on(type, (raise, event) => handler(raise, event)) });

  const registered: ReadonlyMap<string, Handler> = new Map(handlers);
  return {
    canHandle: (event) => registered.has(event.type),
    handle: async (raise, envelope) => {
      await registered.get(envelope.payload.type)?.(raise, envelope.payload, envelope);
    },
  };
}
