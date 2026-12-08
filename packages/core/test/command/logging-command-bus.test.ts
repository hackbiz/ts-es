// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/command/LoggingCommandBusTest.kt
import { describe, expect, it } from 'vitest';
import { CounterId } from '../../../testing/fixtures/counter.ts';
import {
  createCounterCommand,
  createCounterHandler,
  incrementCounterCommand,
  incrementCounterHandler,
} from '../../../testing/fixtures/counter-commands.ts';
import {
  createLoggingCommandBus,
  type DomainError,
  either,
  type Raise,
  simpleCommandBusBuilder,
} from '../../src/index.ts';

const recordingLogger = () => {
  const messages: string[] = [];
  return { messages, info: (message: string) => void messages.push(message) };
};

describe('createLoggingCommandBus', () => {
  it('デリゲート先へ委譲して結果を返す', async () => {
    const inner = simpleCommandBusBuilder().register('CreateCounter', createCounterHandler).build();
    const bus = createLoggingCommandBus(inner, recordingLogger());
    const counterId = CounterId.generate();

    const result = await either((raise: Raise<DomainError>) =>
      bus.dispatch(raise, createCounterCommand({ counterId, initialValue: 42 })),
    );

    expect(result.ok && result.value.aggregate).toEqual({ id: counterId, value: 42, version: 1 });
  });

  it('ハンドラーのエラーがそのまま伝搬する', async () => {
    const inner = simpleCommandBusBuilder()
      .register('IncrementCounter', incrementCounterHandler())
      .build();
    const bus = createLoggingCommandBus(inner, recordingLogger());
    const counterId = CounterId.generate();

    const result = await either((raise: Raise<DomainError>) =>
      bus.dispatch(raise, incrementCounterCommand({ counterId })),
    );

    expect(result).toEqual({ ok: false, error: { type: 'CounterNotFound', counterId } });
  });

  it('コマンド名・ID・実行時間をログに出す', async () => {
    const inner = simpleCommandBusBuilder().register('CreateCounter', createCounterHandler).build();
    const logger = recordingLogger();
    const command = createCounterCommand();

    await either((raise: Raise<DomainError>) =>
      createLoggingCommandBus(inner, logger).dispatch(raise, command),
    );

    expect(logger.messages).toHaveLength(2);
    expect(logger.messages[0]).toBe(`Dispatching command: CreateCounter (id=${command.commandId})`);
    expect(logger.messages[1]).toMatch(
      new RegExp(
        `^Command completed: CreateCounter \\(id=${command.commandId}\\) in \\d+\\.\\d{2}ms$`,
      ),
    );
  });
});
