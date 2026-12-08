// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/command/CommandIdempotencyStore.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/command/IdempotencyCommandBusMiddleware.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/command/CommandError.kt
import { ensure } from '../error/raise.ts';
import type { CommandId } from './command.ts';
import type { CommandBusMiddleware } from './command-bus.ts';

/** 同じ commandId のコマンドが既に処理済み(二重投入) */
export type DuplicateCommand = { readonly type: 'DuplicateCommand'; readonly commandId: CommandId };

/** コマンド処理に関するエラー(ルーティング系の `CommandBusError` とは別) */
export type CommandError = DuplicateCommand;

/**
 * 処理済みコマンドの {@link CommandId} を記録し、二重投入を検知するためのストア
 *
 * 実装はインフラ層に置く。{@link createIdempotencyMiddleware} と組み合わせて使う。
 */
export interface CommandIdempotencyStore {
  /** commandId が処理済みとして記録されているか */
  isProcessed(commandId: CommandId): Promise<boolean>;
  /** commandId を処理済みとして記録する。同じ commandId で複数回呼ばれても安全(冪等)であること */
  markProcessed(commandId: CommandId): Promise<void>;
}

/**
 * コマンドの二重投入を検知するミドルウェア
 *
 * - 処理済みの commandId なら {@link DuplicateCommand} を raise し、後続を実行しない
 * - 未処理なら後続を実行し、成功後に処理済みとして記録する
 *
 * 後続が raise した場合は記録しないため、失敗したコマンドは同じ commandId で再送できる
 * (at-least-once)。冪等性を効かせるには、再送時に同じ commandId を渡すこと。
 */
export function createIdempotencyMiddleware(store: CommandIdempotencyStore): CommandBusMiddleware {
  return {
    intercept: async (raise, command, next) => {
      const { commandId } = command;
      ensure(
        raise,
        !(await store.isProcessed(commandId)),
        (): DuplicateCommand => ({ type: 'DuplicateCommand', commandId }),
      );
      const result = await next.dispatch(raise, command);
      await store.markProcessed(commandId);
      return result;
    },
  };
}
