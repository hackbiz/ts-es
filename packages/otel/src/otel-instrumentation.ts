// 移植元:
// - framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/MetricsConfig.kt
// - framework/src/jvmMain/kotlin/com/oghrk/es/observability/tracing/TracingConfig.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/config/MetricsConfigBuilder.kt
// - framework-jdbc/src/main/kotlin/com/oghrk/es/config/TracingConfigBuilder.kt
// (移植元で未使用の enableSagaMetrics は移植しない)
import type { MeterProvider, TracerProvider } from '@opentelemetry/api';
import type { Instrumentation } from '@ts-es/core';
import { createInstrumentedEventStore } from './instrumented-event-store.ts';
import { createInstrumentedOutboxRelay } from './instrumented-outbox-relay.ts';
import { createInstrumentedSnapshotStore } from './instrumented-snapshot-store.ts';
import { createMetricsCommandBusMiddleware } from './metrics-command-bus-middleware.ts';
import type { MetricsOptions } from './metrics-options.ts';
import { registerProjectionMetrics } from './projection-metrics.ts';
import { createTracedEventStore } from './traced-event-store.ts';
import { createTracingCommandBusMiddleware } from './tracing-command-bus-middleware.ts';
import { createTracingHelper } from './tracing-helper.ts';

/** メーターの計装スコープ名 */
const INSTRUMENTATION_NAME = '@ts-es/otel';

/** {@link otelMetrics} の設定 */
export type OtelMetricsConfig = {
  readonly meterProvider: MeterProvider;
  /** メトリクス名のプレフィックス(既定は `eventsourcing`) */
  readonly prefix?: string;
  /** すべてのメトリクスに付ける属性(移植元の共通タグ) */
  readonly tags?: Readonly<Record<string, string>>;
  /** イベントストアのメトリクス(既定は true) */
  readonly enableEventStoreMetrics?: boolean;
  /** コマンドバスのメトリクス(既定は true) */
  readonly enableCommandBusMetrics?: boolean;
  /** スナップショットストアのメトリクス(既定は true) */
  readonly enableSnapshotStoreMetrics?: boolean;
  /** Outbox Relay のメトリクス(既定は true) */
  readonly enableOutboxRelayMetrics?: boolean;
  /** Projection のメトリクス(既定は true) */
  readonly enableProjectionMetrics?: boolean;
};

/**
 * OpenTelemetry のメトリクスでフレームワークの構成要素を計測する {@link Instrumentation} を作る
 *
 * ```ts
 * const framework = createEventSourcingFramework({
 *   database,
 *   eventSerializer,
 *   metrics: otelMetrics({ meterProvider, prefix: 'eventsourcing', tags: { app: 'my-service' } }),
 * });
 * ```
 */
export function otelMetrics(config: OtelMetricsConfig): Instrumentation {
  const {
    meterProvider,
    enableEventStoreMetrics = true,
    enableCommandBusMetrics = true,
    enableSnapshotStoreMetrics = true,
    enableOutboxRelayMetrics = true,
    enableProjectionMetrics = true,
  } = config;
  const options: MetricsOptions = {
    meter: meterProvider.getMeter(INSTRUMENTATION_NAME),
    prefix: config.prefix ?? 'eventsourcing',
    tags: config.tags ?? {},
  };
  return {
    ...(enableEventStoreMetrics && {
      eventStore: (store) => createInstrumentedEventStore(store, options),
    }),
    ...(enableSnapshotStoreMetrics && {
      snapshotStore: (store) => createInstrumentedSnapshotStore(store, options),
    }),
    ...(enableOutboxRelayMetrics && {
      outboxRelay: (relay) => createInstrumentedOutboxRelay(relay, options),
    }),
    ...(enableCommandBusMetrics && {
      commandBusMiddleware: createMetricsCommandBusMiddleware(options),
    }),
    ...(enableProjectionMetrics && {
      projectionManager: (manager, eventStore) =>
        registerProjectionMetrics(manager, eventStore, options),
    }),
  };
}

/**
 * OpenTelemetry のトレーシングでイベントストアとコマンドバスをトレースする {@link Instrumentation} を作る
 *
 * ```ts
 * const framework = createEventSourcingFramework({
 *   database,
 *   eventSerializer,
 *   tracing: otelTracing({ tracerProvider: trace.getTracerProvider() }),
 * });
 * ```
 *
 * @param config.propagateCorrelationId correlationId / causationId をスパンの属性に記録するか(既定は true)
 */
export function otelTracing(config: {
  readonly tracerProvider: TracerProvider;
  readonly propagateCorrelationId?: boolean;
}): Instrumentation {
  const tracing = createTracingHelper(config);
  return {
    eventStore: (store) => createTracedEventStore(store, tracing),
    commandBusMiddleware: createTracingCommandBusMiddleware(tracing),
  };
}
