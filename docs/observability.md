# 可観測性(OpenTelemetry)

`@ts-es/otel` は OpenTelemetry のメトリクスとトレーシングでフレームワークを計測します。`@opentelemetry/api` は peer dependency です(SDK の初期化は利用者が行います)。

```ts
import { metrics, trace } from '@opentelemetry/api';
import { otelMetrics, otelTracing } from '@ts-es/otel';

const framework = createEventSourcingFramework({
  database,
  eventSerializer: serializer,
  metrics: otelMetrics({
    meterProvider: metrics.getMeterProvider(),
    prefix: 'eventsourcing', // 既定
    tags: { app: 'my-service' }, // すべてのメトリクスに付ける属性
    enableSnapshotStoreMetrics: false, // 計測ごとに無効にできる(既定はすべて有効)
  }),
  tracing: otelTracing({ tracerProvider: trace.getTracerProvider() }),
});
```

| メトリクス | 種類 | 属性 |
|---|---|---|
| `{prefix}.events.appended` / `{prefix}.events.appended.batch_size` | Counter / Histogram | `aggregate_type` |
| `{prefix}.eventstore.append.duration` | Histogram(秒) | `aggregate_type`, `outcome` |
| `{prefix}.eventstore.optimistic_lock.failures` | Counter | `aggregate_type` |
| `{prefix}.eventstore.load.duration` / `.load.event_count` / `.find_all.duration` / `.find_all.event_count` | Histogram | - |
| `{prefix}.command.dispatched` / `{prefix}.command.duration` / `{prefix}.command.failed` | Counter / Histogram(秒) / Counter | `command`(コマンドの `type`)、`outcome` / `error_type` |
| `{prefix}.snapshot.created` / `.hit` / `.miss` | Counter | `aggregate_type` |
| `{prefix}.outbox.process.duration` / `{prefix}.outbox.events.published` | Histogram(秒) / Counter | - |
| `{prefix}.projection.position` / `{prefix}.projection.lag` | ObservableGauge | `projector` |
| `{prefix}.saga.handle.duration` / `{prefix}.saga.events.processed` | Histogram(秒) / Counter | `event_type`, `outcome` |

| スパン | 属性 |
|---|---|
| `EventStore.append` | `aggregate_id`, `aggregate_type`, `event_count`, `expected_version`, `correlation_id`, `causation_id` |
| `EventStore.findByAggregateId` / `EventStore.findAll` | `aggregate_id`, `from_version` / `from_position`, `limit`、`event_count` |
| `CommandBus.dispatch {type}` | `command`, `command_id`, `correlation_id` |
| `SagaManager.handle` | `event_type`, `aggregate_id`, `correlation_id`, `causation_id` |

- スパンは非同期境界をまたいでアクティブなまま伝播します(Node では SDK が登録する `AsyncLocalStorageContextManager` が必要です)。コマンドのスパンの中で保存したイベントのスパンは、コマンドのスパンの子になります
- raise されたエラーはスパンのエラーにせず、`raised=true` 属性を付けます。例外はエラーとして記録します
- Saga の計測はフレームワークが自動では配線しません。`createSagaManager` で作った SagaManager を包む同期ハンドラーとして登録します: `syncHandlers: [createTracedSagaEventHandler(sagaManager, createTracingHelper({ tracerProvider })), createMetricsSagaEventHandler(sagaManager, { meter, prefix: 'eventsourcing' })]`
- Outbox Relay のメトリクスは、計測で包んだ Relay の `processOnce()` を呼んだときに記録されます(移植元と同じく、`start()` のバックグラウンドのポーリングは計測しません)
- デコレータは個別にも使えます: `createInstrumentedEventStore` / `createInstrumentedSnapshotStore` / `createInstrumentedOutboxRelay` / `createMetricsCommandBusMiddleware` / `registerProjectionMetrics` / `createTracedEventStore` / `createTracingCommandBusMiddleware`
