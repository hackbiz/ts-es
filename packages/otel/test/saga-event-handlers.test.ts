// 移植元:
// - framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/MetricsSagaEventHandler.kt
// - framework/src/jvmMain/kotlin/com/oghrk/es/observability/tracing/TracedSagaEventHandler.kt
// (移植元には単体テストが無いため、ドキュメントのメトリクス・スパン一覧の契約と、
//  Saga が発行するコマンドの処理までスパンが伝播すること(非同期境界をまたぐ伝播)を検証する)
import { trace } from '@opentelemetry/api';
import {
  createSagaManager,
  type DomainEvent,
  either,
  eventEnvelope,
  eventMetadata,
  type SagaManager,
} from '@ts-es/core';
import { createInMemorySagaStore } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { type OrderPlaced, orderSaga } from '../../testing/fixtures/order-saga.ts';
import {
  createMetricsSagaEventHandler,
  createTracedSagaEventHandler,
  createTracingHelper,
} from '../src/index.ts';
import { createTestMetrics, createTestTracing, useContextManager } from './support/otel.ts';

const prefix = 'es';

const orderPlaced: OrderPlaced = {
  type: 'OrderPlaced',
  orderId: 'order-1',
  customerId: 'customer-1',
  productId: 'product-1',
  quantity: 2,
  totalAmount: 1000,
};

const envelopeOf = (event: DomainEvent, metadata = eventMetadata()) =>
  eventEnvelope({ payload: event, aggregateId: 'order-1', aggregateType: 'Order', metadata });

/** handle が例外を投げる SagaManager */
const failingSagaManager: SagaManager = {
  handle: async () => {
    throw new Error('saga store unavailable');
  },
  startTimeoutProcessing: () => {},
  stopTimeoutProcessing: async () => {},
};

describe('MetricsSagaEventHandler', () => {
  it('Saga の処理時間(success)と処理したイベント数が記録される', async () => {
    const { meterProvider, metrics } = createTestMetrics();
    const handled: DomainEvent[] = [];
    const sagaManager: SagaManager = {
      ...failingSagaManager,
      handle: async (event) => {
        handled.push(event);
      },
    };
    const handler = createMetricsSagaEventHandler(sagaManager, {
      meter: meterProvider.getMeter('test'),
      prefix,
      tags: { app: 'myapp' },
    });

    expect(handler.canHandle(orderPlaced)).toBe(true);
    await either((raise) => handler.handle(raise, envelopeOf(orderPlaced)));

    expect(handled).toEqual([orderPlaced]);
    const timer = await metrics.histogram(`${prefix}.saga.handle.duration`, {
      event_type: 'OrderPlaced',
      outcome: 'success',
      app: 'myapp',
    });
    expect(timer?.count).toBe(1);
    expect(
      await metrics.counter(`${prefix}.saga.events.processed`, { event_type: 'OrderPlaced' }),
    ).toBe(1);
  });

  it('例外は処理時間(error)を記録して投げ直す', async () => {
    const { meterProvider, metrics } = createTestMetrics();
    const handler = createMetricsSagaEventHandler(failingSagaManager, {
      meter: meterProvider.getMeter('test'),
      prefix,
    });

    await expect(either((raise) => handler.handle(raise, envelopeOf(orderPlaced)))).rejects.toThrow(
      'saga store unavailable',
    );

    const timer = await metrics.histogram(`${prefix}.saga.handle.duration`, {
      event_type: 'OrderPlaced',
      outcome: 'error',
    });
    expect(timer?.count).toBe(1);
    expect(await metrics.counter(`${prefix}.saga.events.processed`)).toBeUndefined();
  });
});

describe('TracedSagaEventHandler', () => {
  useContextManager();

  it('SagaManager.handle スパンに event_type / aggregate_id / correlation_id を記録する', async () => {
    const { tracerProvider, finishedSpans } = createTestTracing();
    const sagaManager = createSagaManager({
      sagaStore: createInMemorySagaStore(),
      sagas: [orderSaga()],
    });
    const handler = createTracedSagaEventHandler(
      sagaManager,
      createTracingHelper({ tracerProvider }),
    );

    expect(handler.canHandle(orderPlaced)).toBe(true);
    await either((raise) =>
      handler.handle(
        raise,
        envelopeOf(orderPlaced, eventMetadata({ correlationId: 'corr-1', causationId: 'cause-1' })),
      ),
    );

    const spans = await finishedSpans();
    expect(spans.map((span) => span.name)).toEqual(['SagaManager.handle']);
    expect(spans[0]?.attributes).toEqual({
      event_type: 'OrderPlaced',
      aggregate_id: 'order-1',
      correlation_id: 'corr-1',
      causation_id: 'cause-1',
    });
  });

  it('Saga が発行するコマンドのディスパッチまでスパンがアクティブのまま伝播する', async () => {
    const { tracerProvider, finishedSpans } = createTestTracing();
    const activeSpanIds: (string | undefined)[] = [];
    const sagaManager = createSagaManager({
      sagaStore: createInMemorySagaStore(),
      sagas: [orderSaga()],
      config: {
        commandDispatcher: {
          dispatch: async () => {
            activeSpanIds.push(trace.getActiveSpan()?.spanContext().spanId);
          },
        },
      },
    });
    const handler = createTracedSagaEventHandler(
      sagaManager,
      createTracingHelper({ tracerProvider }),
    );

    await either((raise) => handler.handle(raise, envelopeOf(orderPlaced)));

    const sagaSpan = (await finishedSpans())[0];
    // 開始イベントで在庫引当コマンドが1つ発行される(Saga ストアの await の後)
    expect(activeSpanIds).toEqual([sagaSpan?.spanContext().spanId]);
  });

  it('例外はスパンにエラーとして記録して投げ直す', async () => {
    const { tracerProvider, finishedSpans } = createTestTracing();
    const handler = createTracedSagaEventHandler(
      failingSagaManager,
      createTracingHelper({ tracerProvider }),
    );

    await expect(either((raise) => handler.handle(raise, envelopeOf(orderPlaced)))).rejects.toThrow(
      'saga store unavailable',
    );

    expect((await finishedSpans())[0]?.status.message).toBe('saga store unavailable');
  });
});
