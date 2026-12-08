// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/command/IdempotencyCommandBusMiddlewareTest.kt
import { createInMemoryCommandIdempotencyStore } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { CounterId } from '../../../testing/fixtures/counter.ts';
import {
  createCounterCommand,
  createCounterHandler,
  incrementCounterCommand,
  incrementCounterHandler,
} from '../../../testing/fixtures/counter-commands.ts';
import {
  type CommandBus,
  CommandId,
  createIdempotencyMiddleware,
  type DomainError,
  either,
  type Raise,
  simpleCommandBusBuilder,
  withMiddleware,
} from '../../src/index.ts';

const setup = () => {
  const store = createInMemoryCommandIdempotencyStore();
  const bus = withMiddleware(
    simpleCommandBusBuilder()
      .register('CreateCounter', createCounterHandler)
      .register('IncrementCounter', incrementCounterHandler())
      .build(),
    createIdempotencyMiddleware(store),
  );
  return { store, bus };
};

const dispatch = (bus: CommandBus, command: Parameters<CommandBus['dispatch']>[1]) =>
  either((raise: Raise<DomainError>) => bus.dispatch(raise, command));

describe('createIdempotencyMiddleware', () => {
  it('初回コマンドは成功し、処理済みとして記録される', async () => {
    const { store, bus } = setup();
    const command = createCounterCommand({ initialValue: 1 });

    const result = await dispatch(bus, command);

    expect(result.ok).toBe(true);
    expect(await store.isProcessed(command.commandId)).toBe(true);
  });

  it('同一 commandId の2回目は DuplicateCommand を raise する', async () => {
    const { store, bus } = setup();
    const commandId = CommandId.generate();

    expect((await dispatch(bus, createCounterCommand({ initialValue: 1, commandId }))).ok).toBe(
      true,
    );
    const result = await dispatch(bus, createCounterCommand({ initialValue: 2, commandId }));

    expect(result).toEqual({ ok: false, error: { type: 'DuplicateCommand', commandId } });
    // 重複は記録を増やさない(1件のまま)
    expect(store.size()).toBe(1);
  });

  it('異なる commandId のコマンドは成功する', async () => {
    const { store, bus } = setup();

    expect((await dispatch(bus, createCounterCommand({ initialValue: 1 }))).ok).toBe(true);
    expect((await dispatch(bus, createCounterCommand({ initialValue: 2 }))).ok).toBe(true);

    expect(store.size()).toBe(2);
  });

  it('後続が raise した場合は記録されず、同じ commandId で再送できる', async () => {
    const { store, bus } = setup();
    const commandId = CommandId.generate();
    const counterId = CounterId.generate();
    // 存在しないカウンターへの increment は CounterNotFound を raise する
    const command = incrementCounterCommand({ counterId, commandId });

    const first = await dispatch(bus, command);
    expect(first.ok).toBe(false);

    // 失敗したコマンドは記録されない(at-least-once)
    expect(await store.isProcessed(commandId)).toBe(false);

    // 2回目: DuplicateCommand ではなくハンドラーまで到達する(= 再送可能)
    const second = await dispatch(bus, command);
    expect(second).toEqual({ ok: false, error: { type: 'CounterNotFound', counterId } });
  });
});
