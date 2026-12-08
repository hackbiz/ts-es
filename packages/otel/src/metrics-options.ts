import type { Attributes, Meter } from '@opentelemetry/api';

/**
 * メトリクスを記録するデコレータの共通オプション(移植元の MeterRegistry / prefix / commonTags)
 *
 * メトリクス名は `{prefix}.events.appended` のように prefix で始まる。
 */
export type MetricsOptions = {
  readonly meter: Meter;
  readonly prefix: string;
  /** すべてのメトリクスに付ける属性(移植元の共通タグ) */
  readonly tags?: Readonly<Record<string, string>>;
};

/**
 * 所要時間のヒストグラムを作る(移植元の Timer)。単位は秒
 *
 * 計測の開始時に `start()` を呼び、返された関数に属性を渡して記録する。
 */
export function durationHistogram(
  meter: Meter,
  name: string,
): { start(): (attributes: Attributes) => void } {
  const histogram = meter.createHistogram(name, { unit: 's' });
  return {
    start: () => {
      const startedAt = performance.now();
      return (attributes) => histogram.record((performance.now() - startedAt) / 1000, attributes);
    },
  };
}
