// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/tracing/TracedSagaEventHandler.kt
import type { EventHandler, SagaManager } from '@ts-es/core';
import type { TracingHelper } from './tracing-helper.ts';

/**
 * `SagaManager.handle` の呼び出しをスパン `SagaManager.handle` で包むイベントハンドラー
 *
 * event_type / aggregate_id と、イベントのメタデータの correlation_id / causation_id を記録する。
 * Saga が発行するコマンドのディスパッチはこのスパンがアクティブな状態で行われる。
 * すべてのイベントを処理する(Saga の振り分けは SagaManager が行う)。同期ハンドラー(`syncHandlers`)
 * として登録して使う。
 */
export function createTracedSagaEventHandler(
  sagaManager: SagaManager,
  tracing: TracingHelper,
): EventHandler {
  return {
    canHandle: () => true,
    handle: (_raise, envelope) =>
      tracing.withSpan(
        'SagaManager.handle',
        {
          attributes: {
            event_type: envelope.payload.type,
            aggregate_id: envelope.aggregateId,
          },
        },
        (span) => {
          tracing.linkCorrelationId(envelope.metadata, span);
          return sagaManager.handle(envelope.payload);
        },
      ),
  };
}
