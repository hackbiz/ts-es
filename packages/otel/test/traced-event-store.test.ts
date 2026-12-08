// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/observability/tracing/TracedEventStoreTest.kt
import { either, eventEnvelope, eventMetadata } from '@ts-es/core';
import { createInMemoryEventStore } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  type CounterEvent,
  CounterId,
  counterEventSerializer,
  createCounter,
} from '../../testing/fixtures/counter.ts';
import { createTracedEventStore, createTracingHelper } from '../src/index.ts';
import { createTestTracing, useContextManager } from './support/otel.ts';

const envelopesOf = (
  counterId: CounterId,
  events: readonly CounterEvent[],
  metadata = eventMetadata(),
) =>
  events.map((payload) =>
    eventEnvelope({ payload, aggregateId: counterId, aggregateType: 'Counter', metadata }),
  );

const createTestSetup = (propagateCorrelationId?: boolean) => {
  const { tracerProvider, finishedSpans, reset } = createTestTracing();
  const helper = createTracingHelper({
    tracerProvider,
    ...(propagateCorrelationId !== undefined && { propagateCorrelationId }),
  });
  const store = createTracedEventStore(createInMemoryEventStore(counterEventSerializer), helper);
  return { finishedSpans, reset, store };
};

describe('TracedEventStore', () => {
  useContextManager();

  describe('append', () => {
    it('EventStore.appendスパンが生成される', async () => {
      const { finishedSpans, store } = createTestSetup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 42);

      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );

      const spans = await finishedSpans();
      expect(spans).toHaveLength(1);
      const span = spans[0];
      expect(span?.name).toBe('EventStore.append');
      expect(span?.attributes).toMatchObject({
        aggregate_id: counterId,
        aggregate_type: 'Counter',
        event_count: 1,
        expected_version: 0,
      });
    });

    it('OptimisticLockError時もスパンが生成される', async () => {
      const { finishedSpans, store } = createTestSetup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);
      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );

      // バージョン不一致
      const result = await either((raise) =>
        store.append(
          raise,
          counterId,
          'Counter',
          envelopesOf(counterId, [{ type: 'CounterIncremented', counterId, amount: 1 }]),
          0,
        ),
      );
      expect(result.ok).toBe(false);

      const spans = (await finishedSpans()).filter((span) => span.name === 'EventStore.append');
      expect(spans).toHaveLength(2);
      // 2番目のスパンにもaggregate_type属性が記録されている
      expect(spans[1]?.attributes.aggregate_type).toBe('Counter');
      // raise はエラーとして記録せず、raised 属性を付ける
      expect(spans[1]?.attributes.raised).toBe(true);
      expect(spans[1]?.events).toHaveLength(0);
    });

    it('最初のイベントの correlationId と causationId をスパンに記録する', async () => {
      const { finishedSpans, store } = createTestSetup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 1);

      await either((raise) =>
        store.append(
          raise,
          counterId,
          'Counter',
          envelopesOf(
            counterId,
            events,
            eventMetadata({ correlationId: 'corr-1', causationId: 'cause-1' }),
          ),
          0,
        ),
      );

      expect((await finishedSpans())[0]?.attributes).toMatchObject({
        correlation_id: 'corr-1',
        causation_id: 'cause-1',
      });
    });

    it('propagateCorrelationId=false なら correlationId を記録しない', async () => {
      const { finishedSpans, store } = createTestSetup(false);
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 1);

      await either((raise) =>
        store.append(
          raise,
          counterId,
          'Counter',
          envelopesOf(counterId, events, eventMetadata({ correlationId: 'corr-1' })),
          0,
        ),
      );

      expect((await finishedSpans())[0]?.attributes.correlation_id).toBeUndefined();
    });
  });

  describe('findAll', () => {
    it('EventStore.findAllスパンが生成される', async () => {
      const { finishedSpans, reset, store } = createTestSetup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);
      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );
      reset();

      const loaded = await store.findAll(0, 100);
      expect(loaded).toHaveLength(1);

      const spans = await finishedSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0]?.name).toBe('EventStore.findAll');
      expect(spans[0]?.attributes).toMatchObject({ from_position: 0, limit: 100, event_count: 1 });
    });
  });

  describe('findByAggregateId', () => {
    it('EventStore.findByAggregateIdスパンが生成される', async () => {
      const { finishedSpans, reset, store } = createTestSetup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);
      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );
      reset();

      const loaded = await store.findByAggregateId(counterId);
      expect(loaded).toHaveLength(1);

      const spans = await finishedSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0]?.name).toBe('EventStore.findByAggregateId');
      expect(spans[0]?.attributes).toMatchObject({
        aggregate_id: counterId,
        from_version: 0,
        event_count: 1,
      });
    });
  });
});
