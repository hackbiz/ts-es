// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/command/CommandBusSagaCommandDispatcher.kt
import { either } from '../error/raise.ts';
import type { Logger } from '../logger.ts';
import type { SagaCommand } from '../saga/saga.ts';
import type { SagaCommandDispatcher } from '../saga/saga-command-delivery.ts';
import type { Command } from './command.ts';
import type { CommandBus } from './command-bus.ts';

/**
 * CommandBus でディスパッチする SagaCommandDispatcher を作る
 *
 * ```ts
 * const sagaCommandDispatcher = createCommandBusSagaCommandDispatcher(commandBus);
 * ```
 *
 * - {@link Command} でもある(`metadata` を持つ)SagaCommand を CommandBus に渡す。
 *   `createCommand` で作ったコマンドを Saga から発行すればよい
 * - Command ではない SagaCommand は警告を出してスキップする
 * - コマンドハンドラーが raise したエラーは、`cause` に持たせた `Error` にして投げる
 *   (`SagaCommandDelivery` のリトライ(at-least-once)に乗せる)
 *
 * @param options.logger スキップの警告の出力先(既定は `console`)
 */
export function createCommandBusSagaCommandDispatcher(
  commandBus: CommandBus,
  options: { readonly logger?: Pick<Logger, 'warn'> } = {},
): SagaCommandDispatcher {
  const { logger = console } = options;
  return {
    dispatch: async (command) => {
      if (!isCommand(command)) {
        logger.warn(
          `SagaCommand ${command.type} does not implement Command, skipping CommandBus dispatch`,
        );
        return;
      }
      const result = await either((raise) => commandBus.dispatch(raise, command));
      if (!result.ok) {
        throw new Error(
          `Failed to dispatch saga command ${command.type} via CommandBus: ${JSON.stringify(result.error)}`,
          { cause: result.error },
        );
      }
    },
  };
}

/** Command(`type` / `commandId` / `metadata` を持つ)かどうか */
function isCommand(command: SagaCommand): command is SagaCommand & Command {
  return 'metadata' in command && typeof command.metadata === 'object' && command.metadata !== null;
}
