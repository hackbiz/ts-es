// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/tracing/TracingCommandBusMiddleware.kt
// (移植元には単体テストが無いため、ドキュメントのスパン一覧の契約を検証する。
//  スパン名のコマンド名はクラス名ではなくコマンドの `type`)
import { commandMetadata, either, simpleCommandBusBuilder, withMiddleware } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { CounterId } from '../../testing/fixtures/counter.ts';
import {
  createCounterCommand,
  createCounterHandler,
  incrementCounterCommand,
  incrementCounterHandler,
} from '../../testing/fixtures/counter-commands.ts';
import { createTracingCommandBusMiddleware, createTracingHelper } from '../src/index.ts';
import { createTestTracing, useContextManager } from './support/otel.ts';

describe('TracingCommandBusMiddleware', () => {
  useContextManager();

  const setup = () => {
    const { tracerProvider, finishedSpans } = createTestTracing();
    const commandBus = withMiddleware(
      simpleCommandBusBuilder()
        .register('CreateCounter', createCounterHandler)
        .register('IncrementCounter', incrementCounterHandler())
        .build(),
      createTracingCommandBusMiddleware(createTracingHelper({ tracerProvider })),
    );
    return { commandBus, finishedSpans };
  };

  it('CommandBus.dispatch {type} スパンに command / command_id / correlation_id を記録する', async () => {
    const { commandBus, finishedSpans } = setup();
    const command = createCounterCommand({
      metadata: commandMetadata({ correlationId: 'corr-1' }),
    });

    const result = await either((raise) => commandBus.dispatch(raise, command));
    expect(result.ok).toBe(true);

    const spans = await finishedSpans();
    expect(spans.map((span) => span.name)).toEqual(['CommandBus.dispatch CreateCounter']);
    expect(spans[0]?.attributes).toEqual({
      command: 'CreateCounter',
      command_id: command.commandId,
      correlation_id: 'corr-1',
    });
  });

  it('correlationId が無ければ correlation_id を記録しない', async () => {
    const { commandBus, finishedSpans } = setup();

    await either((raise) => commandBus.dispatch(raise, createCounterCommand()));

    expect((await finishedSpans())[0]?.attributes.correlation_id).toBeUndefined();
  });

  it('raise されたエラーを伝え、スパンに raised 属性を付ける', async () => {
    const { commandBus, finishedSpans } = setup();

    const result = await either((raise) =>
      commandBus.dispatch(raise, incrementCounterCommand({ counterId: CounterId.generate() })),
    );

    expect(result).toMatchObject({ ok: false, error: { type: 'CounterNotFound' } });
    const span = (await finishedSpans())[0];
    expect(span?.name).toBe('CommandBus.dispatch IncrementCounter');
    expect(span?.attributes.raised).toBe(true);
  });
});
