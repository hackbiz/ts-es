// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/command/LoggingCommandBus.kt
import type { CommandBus } from './command-bus.ts';

/** コマンドのログの出力先。`console` をそのまま渡せる */
export type CommandLogger = { info(message: string): void };

/**
 * コマンド名(`type`)・ID・実行時間をログに出すコマンドバスのデコレータ
 *
 * 失敗したコマンドは完了ログを出さず、エラーをそのまま伝える。
 *
 * @param logger ログの出力先(既定は `console`)
 */
export function createLoggingCommandBus(
  delegate: CommandBus,
  logger: CommandLogger = console,
): CommandBus {
  return {
    dispatch: async (raise, command) => {
      const { type, commandId } = command;
      logger.info(`Dispatching command: ${type} (id=${commandId})`);
      const startTime = performance.now();

      const result = await delegate.dispatch(raise, command);

      const elapsedMs = (performance.now() - startTime).toFixed(2);
      logger.info(`Command completed: ${type} (id=${commandId}) in ${elapsedMs}ms`);
      return result;
    },
  };
}
