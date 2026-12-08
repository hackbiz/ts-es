// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/command/EventDispatchMiddleware.kt
import { dispatchAwe, type EventDispatcher } from '../messaging/event-dispatcher.ts';
import { toEventMetadata } from './command.ts';
import type { CommandBusMiddleware } from './command-bus.ts';

/**
 * コマンドが返したイベントを自動的にディスパッチするミドルウェア
 *
 * コマンドのメタデータ(correlationId / causationId / userId)は {@link toEventMetadata} で
 * イベントのメタデータに変換され、保存されるイベントに伝播する。イベントがなければ何もしない。
 */
export function createEventDispatchMiddleware(
  eventDispatcher: EventDispatcher,
): CommandBusMiddleware {
  return {
    intercept: async (raise, command, next) => {
      const result = await next.dispatch(raise, command);
      if (result.events.length > 0) {
        await dispatchAwe(raise, eventDispatcher, result, toEventMetadata(command));
      }
      return result;
    },
  };
}
