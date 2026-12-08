// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/MetricsSagaEventHandler.kt
import type { EventHandler, SagaManager } from '@ts-es/core';
import { durationHistogram, type MetricsOptions } from './metrics-options.ts';

/**
 * `SagaManager.handle` を呼び、メトリクスを記録するイベントハンドラー
 *
 * - `{prefix}.saga.handle.duration`: 所要時間(outcome = success / error)
 * - `{prefix}.saga.events.processed`: 処理したイベント数
 *
 * いずれも event_type 属性付き。すべてのイベントを処理する(Saga の振り分けは SagaManager が行う)。
 * 同期ハンドラー(`syncHandlers`)として登録して使う。`handle` の例外は記録してから投げ直す。
 */
export function createMetricsSagaEventHandler(
  sagaManager: SagaManager,
  options: MetricsOptions,
): EventHandler {
  const { meter, prefix, tags = {} } = options;
  const duration = durationHistogram(meter, `${prefix}.saga.handle.duration`);
  const processed = meter.createCounter(`${prefix}.saga.events.processed`);

  return {
    canHandle: () => true,
    handle: async (_raise, envelope) => {
      const attributes = { ...tags, event_type: envelope.payload.type };
      const stop = duration.start();
      try {
        await sagaManager.handle(envelope.payload);
      } catch (error) {
        stop({ ...attributes, outcome: 'error' });
        throw error;
      }
      stop({ ...attributes, outcome: 'success' });
      processed.add(1, attributes);
    },
  };
}
