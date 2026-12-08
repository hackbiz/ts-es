// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/tracing/TracingCommandBusMiddleware.kt
import type { CommandBusMiddleware } from '@ts-es/core';
import type { TracingHelper } from './tracing-helper.ts';

/**
 * スパンを記録するコマンドバスのミドルウェア
 *
 * スパン名は `CommandBus.dispatch {type}`(移植元はコマンドのクラス名)で、command / command_id と、
 * コマンドのメタデータに correlationId があれば correlation_id を記録する。
 */
export function createTracingCommandBusMiddleware(tracing: TracingHelper): CommandBusMiddleware {
  return {
    intercept: (raise, command, next) =>
      tracing.withRaiseSpan(
        raise,
        `CommandBus.dispatch ${command.type}`,
        {
          attributes: {
            command: command.type,
            command_id: command.commandId,
            ...(command.metadata.correlationId !== undefined && {
              correlation_id: command.metadata.correlationId,
            }),
          },
        },
        (inner) => next.dispatch(inner, command),
      ),
  };
}
