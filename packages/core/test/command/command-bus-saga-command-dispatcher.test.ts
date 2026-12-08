// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/command/CommandBusSagaCommandDispatcherTest.kt
import { describe, expect, it } from 'vitest';
import {
  type CreateCounterCommand,
  createCounterCommand,
  createCounterHandler,
} from '../../../testing/fixtures/counter-commands.ts';
import {
  CommandId,
  createCommandBusSagaCommandDispatcher,
  type SagaCommand,
  simpleCommandBusBuilder,
} from '../../src/index.ts';

const logger = (logs: string[]) => ({
  warn: (message: string) => logs.push(`warn: ${message}`),
  error: (message: string) => logs.push(`error: ${message}`),
});

describe('createCommandBusSagaCommandDispatcher', () => {
  it('Command でもある SagaCommand を CommandBus 経由でディスパッチする', async () => {
    const dispatched: CreateCounterCommand[] = [];
    const commandBus = simpleCommandBusBuilder()
      .register<CreateCounterCommand>('CreateCounter', (raise, command) => {
        dispatched.push(command);
        return createCounterHandler(raise, command);
      })
      .build();
    const command = createCounterCommand();

    await createCommandBusSagaCommandDispatcher(commandBus).dispatch(command);

    expect(dispatched).toEqual([command]);
  });

  it('Command ではない SagaCommand は警告を出してスキップする', async () => {
    const logs: string[] = [];
    const dispatcher = createCommandBusSagaCommandDispatcher(simpleCommandBusBuilder().build(), {
      logger: logger(logs),
    });
    const plain: SagaCommand = { type: 'PlainSagaCommand', commandId: CommandId.generate() };

    // 例外を投げない
    await dispatcher.dispatch(plain);

    expect(logs).toEqual([
      'warn: SagaCommand PlainSagaCommand does not implement Command, skipping CommandBus dispatch',
    ]);
  });

  it('コマンドハンドラーが raise したエラーは cause に持たせた例外にする(配送のリトライに乗せる)', async () => {
    const dispatcher = createCommandBusSagaCommandDispatcher(simpleCommandBusBuilder().build());

    const error = await dispatcher
      .dispatch(createCounterCommand())
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      message:
        'Failed to dispatch saga command CreateCounter via CommandBus: {"type":"HandlerNotFound","commandType":"CreateCounter"}',
      cause: { type: 'HandlerNotFound', commandType: 'CreateCounter' },
    });
  });
});
