// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/observability/metrics/MetricsCommandBusMiddlewareTest.kt
//
// command タグはコマンドのクラス名ではなく `type`
import { either, simpleCommandBusBuilder, withMiddleware } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { CounterId } from '../../testing/fixtures/counter.ts';
import {
  createCounterCommand,
  createCounterHandler,
  incrementCounterCommand,
  incrementCounterHandler,
} from '../../testing/fixtures/counter-commands.ts';
import { createMetricsCommandBusMiddleware } from '../src/index.ts';
import { createTestMetrics } from './support/otel.ts';

const prefix = 'es';

describe('MetricsCommandBusMiddleware', () => {
  describe('コマンド成功時', () => {
    it('dispatched, duration(success)が記録される', async () => {
      const { meterProvider, metrics } = createTestMetrics();
      const middleware = createMetricsCommandBusMiddleware({
        meter: meterProvider.getMeter('test'),
        prefix,
      });
      const commandBus = withMiddleware(
        simpleCommandBusBuilder().register('CreateCounter', createCounterHandler).build(),
        middleware,
      );

      const result = await either((raise) =>
        commandBus.dispatch(raise, createCounterCommand({ initialValue: 5 })),
      );
      expect(result.ok).toBe(true);

      // command.dispatched
      expect(
        await metrics.counter(`${prefix}.command.dispatched`, { command: 'CreateCounter' }),
      ).toBe(1);
      // command.duration (success)
      const timer = await metrics.histogram(`${prefix}.command.duration`, {
        command: 'CreateCounter',
        outcome: 'success',
      });
      expect(timer?.count).toBe(1);
    });
  });

  describe('コマンド失敗時', () => {
    it('dispatched, duration(error), failedが記録される', async () => {
      const { meterProvider, metrics } = createTestMetrics();
      const middleware = createMetricsCommandBusMiddleware({
        meter: meterProvider.getMeter('test'),
        prefix,
      });
      const commandBus = withMiddleware(
        simpleCommandBusBuilder().register('IncrementCounter', incrementCounterHandler()).build(),
        middleware,
      );

      // 存在しないカウンターのインクリメント → CounterNotFoundエラー
      const result = await either((raise) =>
        commandBus.dispatch(raise, incrementCounterCommand({ counterId: CounterId.generate() })),
      );
      expect(result.ok).toBe(false);
      expect(result).toMatchObject({ ok: false, error: { type: 'CounterNotFound' } });

      // command.dispatched
      expect(
        await metrics.counter(`${prefix}.command.dispatched`, { command: 'IncrementCounter' }),
      ).toBe(1);
      // command.duration (error)
      const errorTimer = await metrics.histogram(`${prefix}.command.duration`, {
        command: 'IncrementCounter',
        outcome: 'error',
      });
      expect(errorTimer?.count).toBe(1);
      // command.failed
      expect(
        await metrics.counter(`${prefix}.command.failed`, {
          command: 'IncrementCounter',
          error_type: 'CounterNotFound',
        }),
      ).toBe(1);
    });
  });
});
