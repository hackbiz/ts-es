// OpenTelemetry SDK でメトリクスとスパンを記録して検証するテスト用ヘルパー
// (移植元の SimpleMeterRegistry / InMemorySpanExporter に当たる)
import { type Attributes, context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  DataPointType,
  MeterProvider,
  type MetricData,
  MetricReader,
} from '@opentelemetry/sdk-metrics';
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll } from 'vitest';

/**
 * テストファイル単位で AsyncLocalStorage のコンテキストマネージャーを登録する
 *
 * Node では OpenTelemetry SDK(NodeSDK など)が登録するもの。登録しないとスパンが非同期境界を
 * またいでアクティブにならない。
 */
export function useContextManager(): void {
  const contextManager = new AsyncLocalStorageContextManager();
  beforeAll(() => {
    context.setGlobalContextManager(contextManager.enable());
  });
  afterAll(() => {
    context.disable();
  });
}

/** 終了したスパンをメモリに記録する TracerProvider */
export function createTestTracing(): {
  readonly tracerProvider: TracerProvider;
  /** 終了したスパン(終了順)。SimpleSpanProcessor のエクスポートは非同期のため、flush してから返す */
  finishedSpans(): Promise<readonly ReadableSpan[]>;
  /** 記録したスパンを消す */
  reset(): void;
} {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  return {
    tracerProvider,
    finishedSpans: async () => {
      await tracerProvider.forceFlush();
      return exporter.getFinishedSpans();
    },
    reset: () => exporter.reset(),
  };
}

/** `collect()` を呼んだときだけ収集する MetricReader */
class TestMetricReader extends MetricReader {
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

/** ヒストグラムのデータポイント(Micrometer の Timer / DistributionSummary の count と total) */
export type HistogramValue = { readonly count: number; readonly sum: number };

/** 記録されたメトリクスを名前と属性で探す。属性は指定したものがすべて一致するデータポイントを選ぶ */
export type TestMetrics = {
  counter(name: string, attributes?: Attributes): Promise<number | undefined>;
  histogram(name: string, attributes?: Attributes): Promise<HistogramValue | undefined>;
  gauge(name: string, attributes?: Attributes): Promise<number | undefined>;
};

/** 記録したメトリクスをその場で収集できる MeterProvider */
export function createTestMetrics(): {
  readonly meterProvider: MeterProvider;
  readonly metrics: TestMetrics;
} {
  const reader = new TestMetricReader();
  const meterProvider = new MeterProvider({ readers: [reader] });

  const dataPoint = async (name: string, type: DataPointType, attributes: Attributes) => {
    const { resourceMetrics } = await reader.collect();
    const metric: MetricData | undefined = resourceMetrics.scopeMetrics
      .flatMap((scope) => scope.metrics)
      .find((candidate) => candidate.descriptor.name === name);
    if (metric === undefined) return undefined;
    if (metric.dataPointType !== type) {
      throw new Error(`メトリクス ${name} の種類が ${DataPointType[metric.dataPointType]} です`);
    }
    return metric.dataPoints.find((point) =>
      Object.entries(attributes).every(([key, value]) => point.attributes[key] === value),
    )?.value;
  };

  return {
    meterProvider,
    metrics: {
      counter: async (name, attributes = {}) => {
        const value = await dataPoint(name, DataPointType.SUM, attributes);
        return typeof value === 'number' ? value : undefined;
      },
      histogram: async (name, attributes = {}) => {
        const value = await dataPoint(name, DataPointType.HISTOGRAM, attributes);
        return typeof value === 'object' && value !== null && 'count' in value
          ? { count: value.count, sum: value.sum ?? 0 }
          : undefined;
      },
      gauge: async (name, attributes = {}) => {
        const value = await dataPoint(name, DataPointType.GAUGE, attributes);
        return typeof value === 'number' ? value : undefined;
      },
    },
  };
}
