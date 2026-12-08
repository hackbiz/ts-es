// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/observability/metrics/InstrumentedEventStoreTest.kt
import { either, eventEnvelope } from '@ts-es/core';
import { createInMemoryEventStore } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  type CounterEvent,
  CounterId,
  counterEventSerializer,
  createCounter,
} from '../../testing/fixtures/counter.ts';
import { createInstrumentedEventStore } from '../src/index.ts';
import { createTestMetrics } from './support/otel.ts';

const prefix = 'es';

const envelopesOf = (counterId: CounterId, events: readonly CounterEvent[]) =>
  events.map((payload) =>
    eventEnvelope({ payload, aggregateId: counterId, aggregateType: 'Counter' }),
  );

const setup = (tags?: Readonly<Record<string, string>>) => {
  const { meterProvider, metrics } = createTestMetrics();
  const store = createInstrumentedEventStore(createInMemoryEventStore(counterEventSerializer), {
    meter: meterProvider.getMeter('test'),
    prefix,
    ...(tags !== undefined && { tags }),
  });
  return { store, metrics };
};

describe('InstrumentedEventStore', () => {
  describe('append成功時', () => {
    it('カウンターとタイマーが記録される', async () => {
      const { store, metrics } = setup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);

      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );

      // events.appended
      expect(
        await metrics.counter(`${prefix}.events.appended`, { aggregate_type: 'Counter' }),
      ).toBe(1);
      // events.appended.batch_size
      expect(
        await metrics.histogram(`${prefix}.events.appended.batch_size`, {
          aggregate_type: 'Counter',
        }),
      ).toEqual({ count: 1, sum: 1 });
      // eventstore.append.duration(success)
      const timer = await metrics.histogram(`${prefix}.eventstore.append.duration`, {
        aggregate_type: 'Counter',
        outcome: 'success',
      });
      expect(timer?.count).toBe(1);
    });
  });

  describe('OptimisticLockError時', () => {
    it('エラーメトリクスが記録される', async () => {
      const { store, metrics } = setup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);

      // まず1件追加してバージョンを1にする
      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );

      // バージョン不一致で追加(expectedVersion=0だがactualVersion=1)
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

      // optimistic_lock.failures
      expect(
        await metrics.counter(`${prefix}.eventstore.optimistic_lock.failures`, {
          aggregate_type: 'Counter',
        }),
      ).toBe(1);
      // eventstore.append.duration(error)
      const errorTimer = await metrics.histogram(`${prefix}.eventstore.append.duration`, {
        aggregate_type: 'Counter',
        outcome: 'error',
      });
      expect(errorTimer?.count).toBe(1);
    });
  });

  describe('findByAggregateId', () => {
    it('ロード時のタイマーとイベント数が記録される', async () => {
      const { store, metrics } = setup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);
      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );

      const loaded = await store.findByAggregateId(counterId);
      expect(loaded).toHaveLength(1);

      // eventstore.load.duration
      expect((await metrics.histogram(`${prefix}.eventstore.load.duration`))?.count).toBe(1);
      // eventstore.load.event_count
      expect(await metrics.histogram(`${prefix}.eventstore.load.event_count`)).toEqual({
        count: 1,
        sum: 1,
      });
    });
  });

  describe('findAll', () => {
    it('タイマーとイベント数が記録される', async () => {
      const { store, metrics } = setup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);
      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );

      const loaded = await store.findAll(0, 100);
      expect(loaded).toHaveLength(1);

      expect((await metrics.histogram(`${prefix}.eventstore.find_all.duration`))?.count).toBe(1);
      expect(await metrics.histogram(`${prefix}.eventstore.find_all.event_count`)).toEqual({
        count: 1,
        sum: 1,
      });
    });
  });

  describe('共通タグ', () => {
    it('共通タグがメトリクスに付与される', async () => {
      const { store, metrics } = setup({ env: 'test' });
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);
      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );

      expect(
        await metrics.counter(`${prefix}.events.appended`, {
          env: 'test',
          aggregate_type: 'Counter',
        }),
      ).toBe(1);
    });
  });

  describe('委譲', () => {
    it('計測しないメソッドはそのまま委譲する', async () => {
      const { store } = setup();
      const counterId = CounterId.generate();
      const { events } = createCounter(counterId, 10);
      await either((raise) =>
        store.append(raise, counterId, 'Counter', envelopesOf(counterId, events), 0),
      );

      expect(await store.getAggregateVersion(counterId)).toBe(1);
      expect(await store.getLatestGlobalPosition()).toBe(1);
      expect(await store.findByAggregateType('Counter')).toHaveLength(1);
      expect(await store.findByAggregateIdUntilVersion(counterId, 1)).toHaveLength(1);
      expect(await store.findByAggregateIdUntil(counterId, new Date())).toHaveLength(1);
    });
  });
});
