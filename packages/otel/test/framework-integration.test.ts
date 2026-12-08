// 移植元: framework-jdbc/src/test/kotlin/com/oghrk/es/observability/ObservabilityIntegrationTest.kt
//
// フレームワーク(@ts-es/postgres)は PostgreSQL のトランザクションでディスパッチするため、PostgreSQL で検証する。
// 移植元のデコレータの型による判定(shouldBeInstanceOf<InstrumentedEventStore>)は、
// 記録されたメトリクスとスパンによる判定に置き換えた
import { either, type Instrumentation } from '@ts-es/core';
import {
  createEventSourcingFramework,
  createPostgresDatabase,
  type EventSourcingFrameworkOptions,
} from '@ts-es/postgres';
import { createInMemoryEventStore, dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  CounterId,
  counterEventSerializer,
  createCounter,
} from '../../testing/fixtures/counter.ts';
import {
  type CreateCounterCommand,
  createCounterCommand,
  createCounterHandler,
} from '../../testing/fixtures/counter-commands.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { otelMetrics, otelTracing } from '../src/index.ts';
import { createTestMetrics, createTestTracing, useContextManager } from './support/otel.ts';

describe.runIf(await dockerTestsEnabled())('Observability統合', () => {
  const postgres = usePostgres({ truncate: ['events', 'event_global_sequence'] });
  useContextManager();

  const framework = (options: Pick<EventSourcingFrameworkOptions, 'metrics' | 'tracing'> = {}) =>
    createEventSourcingFramework({
      database: createPostgresDatabase(postgres.pool),
      eventSerializer: counterEventSerializer,
      eventStore: (components) => createInMemoryEventStore(components.eventSerializer),
      ...options,
    });

  const dispatchCreated = (es: ReturnType<typeof framework>, value: number) => {
    const counterId = CounterId.generate();
    return either((raise) =>
      es.eventDispatcher.dispatch(
        raise,
        counterId,
        'Counter',
        createCounter(counterId, value).events,
        0,
      ),
    );
  };

  describe('metrics設定', () => {
    it('メトリクスが正しく記録される', async () => {
      const { meterProvider, metrics } = createTestMetrics();
      const es = framework({ metrics: otelMetrics({ meterProvider, prefix: 'test' }) });

      expect((await dispatchCreated(es, 7)).ok).toBe(true);

      expect(await metrics.counter('test.events.appended', { aggregate_type: 'Counter' })).toBe(1);
    });

    it('prefix の既定は eventsourcing', async () => {
      const { meterProvider, metrics } = createTestMetrics();
      const es = framework({ metrics: otelMetrics({ meterProvider }) });

      await dispatchCreated(es, 7);

      expect(
        await metrics.counter('eventsourcing.events.appended', { aggregate_type: 'Counter' }),
      ).toBe(1);
    });

    it('共通タグが全メトリクスに付与される', async () => {
      const { meterProvider, metrics } = createTestMetrics();
      const es = framework({
        metrics: otelMetrics({ meterProvider, prefix: 'test', tags: { app: 'myapp' } }),
      });

      await dispatchCreated(es, 1);

      expect(
        await metrics.counter('test.events.appended', { app: 'myapp', aggregate_type: 'Counter' }),
      ).toBe(1);
    });

    it('enableEventStoreMetrics=false ならイベントストアを計測しない', async () => {
      const { meterProvider, metrics } = createTestMetrics();
      const es = framework({
        metrics: otelMetrics({ meterProvider, prefix: 'test', enableEventStoreMetrics: false }),
      });

      await dispatchCreated(es, 1);

      expect(await metrics.counter('test.events.appended')).toBeUndefined();
    });
  });

  describe('tracing設定', () => {
    it('スパンが正しく生成される', async () => {
      const { tracerProvider, finishedSpans } = createTestTracing();
      const es = framework({ tracing: otelTracing({ tracerProvider }) });

      expect((await dispatchCreated(es, 42)).ok).toBe(true);

      const spans = (await finishedSpans()).filter((span) => span.name === 'EventStore.append');
      expect(spans).toHaveLength(1);
      expect(spans[0]?.attributes.aggregate_type).toBe('Counter');
    });
  });

  describe('metrics + tracing両方設定', () => {
    it('メトリクスとスパンの両方が記録される', async () => {
      const { meterProvider, metrics } = createTestMetrics();
      const { tracerProvider, finishedSpans } = createTestTracing();
      const es = framework({
        metrics: otelMetrics({ meterProvider, prefix: 'test' }),
        tracing: otelTracing({ tracerProvider }),
      });

      expect((await dispatchCreated(es, 99)).ok).toBe(true);

      // メトリクスが記録される
      expect(await metrics.counter('test.events.appended', { aggregate_type: 'Counter' })).toBe(1);
      // スパンが生成される
      expect(
        (await finishedSpans()).filter((span) => span.name === 'EventStore.append'),
      ).toHaveLength(1);
    });
  });

  describe('applyMiddleware統合', () => {
    it('CommandBusにtracing + metricsミドルウェアが追加される', async () => {
      const { meterProvider, metrics } = createTestMetrics();
      const { tracerProvider, finishedSpans } = createTestTracing();
      const es = framework({
        metrics: otelMetrics({ meterProvider, prefix: 'test' }),
        tracing: otelTracing({ tracerProvider }),
      });
      const commandBus = es.commandBus((builder) =>
        builder.register<CreateCounterCommand>('CreateCounter', createCounterHandler),
      );

      const result = await either((raise) =>
        commandBus.dispatch(raise, createCounterCommand({ initialValue: 5 })),
      );
      expect(result.ok).toBe(true);

      // コマンドメトリクス
      expect(await metrics.counter('test.command.dispatched', { command: 'CreateCounter' })).toBe(
        1,
      );
      // コマンドトレーシング。イベントの保存のスパンはコマンドのスパンの子になる
      const spans = await finishedSpans();
      const commandSpans = spans.filter((span) => span.name.startsWith('CommandBus.dispatch'));
      expect(commandSpans).toHaveLength(1);
      const appendSpan = spans.find((span) => span.name === 'EventStore.append');
      expect(appendSpan?.parentSpanContext?.spanId).toBe(commandSpans[0]?.spanContext().spanId);
    });
  });

  describe('未設定時', () => {
    it('metrics/tracing未設定時はデコレータが適用されない', () => {
      const eventStore = createInMemoryEventStore(counterEventSerializer);
      const es = createEventSourcingFramework({
        database: createPostgresDatabase(postgres.pool),
        eventSerializer: counterEventSerializer,
        eventStore: () => eventStore,
      });

      expect(es.eventStore).toBe(eventStore);
    });
  });
});

describe('otelMetrics / otelTracing', () => {
  const hooks = (instrumentation: Instrumentation) =>
    Object.entries(instrumentation)
      .filter(([, hook]) => hook !== undefined)
      .map(([name]) => name)
      .sort();

  it('otelMetrics は既定ですべての計測を有効にする', () => {
    const { meterProvider } = createTestMetrics();

    expect(hooks(otelMetrics({ meterProvider }))).toEqual([
      'commandBusMiddleware',
      'eventStore',
      'outboxRelay',
      'projectionManager',
      'snapshotStore',
    ]);
  });

  it('otelMetrics は無効にした計測のフックを持たない', () => {
    const { meterProvider } = createTestMetrics();

    expect(
      hooks(
        otelMetrics({
          meterProvider,
          enableEventStoreMetrics: false,
          enableCommandBusMetrics: false,
          enableSnapshotStoreMetrics: false,
          enableOutboxRelayMetrics: false,
          enableProjectionMetrics: false,
        }),
      ),
    ).toEqual([]);
  });

  it('otelTracing はイベントストアとコマンドバスをトレースする', () => {
    const { tracerProvider } = createTestTracing();

    expect(hooks(otelTracing({ tracerProvider }))).toEqual(['commandBusMiddleware', 'eventStore']);
  });
});
