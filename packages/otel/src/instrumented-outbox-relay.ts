// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/InstrumentedOutboxRelay.kt
import type { OutboxRelay } from '@ts-es/core';
import { durationHistogram, type MetricsOptions } from './metrics-options.ts';

/**
 * メトリクスを記録する Outbox Relay のデコレータ
 *
 * `processOnce` の所要時間を `{prefix}.outbox.process.duration` に、配信したエントリ数を
 * `{prefix}.outbox.events.published` に記録する。
 *
 * `start` / `stop` / `isRunning` はそのまま委譲する。移植元と同じく、`start()` で始まる
 * バックグラウンドのポーリングは包んだ Relay 自身の `processOnce` を呼ぶため計測されない
 * (計測されるのはこのデコレータの `processOnce` を呼んだときだけ)。
 */
export function createInstrumentedOutboxRelay(
  delegate: OutboxRelay,
  options: MetricsOptions,
): OutboxRelay {
  const { meter, prefix, tags = {} } = options;
  const processDuration = durationHistogram(meter, `${prefix}.outbox.process.duration`);
  const published = meter.createCounter(`${prefix}.outbox.events.published`);

  return {
    processOnce: async () => {
      const stop = processDuration.start();
      const count = await delegate.processOnce();
      stop(tags);
      if (count > 0) published.add(count, tags);
      return count;
    },
    start: () => delegate.start(),
    stop: () => delegate.stop(),
    get isRunning() {
      return delegate.isRunning;
    },
  };
}
