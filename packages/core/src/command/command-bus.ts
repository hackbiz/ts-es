// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/command/CommandBus.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/command/CommandHandler.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/command/CommandBusMiddleware.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/command/SimpleCommandBus.kt
import type { DomainError } from '../error/domain-error.ts';
import { ensureNotNull, type Raise } from '../error/raise.ts';
import type { Command, CommandResult, CommandResultOf } from './command.ts';

/** コマンドを処理して結果を返す。失敗は raise する */
export type CommandHandler<C extends Command> = (
  raise: Raise<DomainError>,
  command: C,
) => CommandResultOf<C> | Promise<CommandResultOf<C>>;

/** コマンドを対応するハンドラーにルーティングする */
export interface CommandBus {
  /** コマンドを処理して結果を返す。戻り値の型はコマンドの型から推論される */
  dispatch<R extends CommandResult>(
    raise: Raise<DomainError>,
    command: Command<string, R>,
  ): Promise<R>;
}

/** コマンドの `type` に対応するハンドラーが登録されていない */
export type HandlerNotFound = { readonly type: 'HandlerNotFound'; readonly commandType: string };

/** コマンドバス固有のエラー(ルーティング) */
export type CommandBusError = HandlerNotFound;

/** コマンドバスのミドルウェア。軽量な横断処理に使う */
export interface CommandBusMiddleware {
  /** `next` にコマンドを渡す前後で処理を行う。`next` を呼ばずに raise してもよい */
  intercept<R extends CommandResult>(
    raise: Raise<DomainError>,
    command: Command<string, R>,
    next: CommandBus,
  ): Promise<R>;
}

/** ミドルウェアを適用したコマンドバスを返す。ミドルウェアは先頭から順に実行される(outermost first) */
export function withMiddleware(
  bus: CommandBus,
  ...middlewares: readonly CommandBusMiddleware[]
): CommandBus {
  return middlewares.reduceRight<CommandBus>(
    (next, middleware) => ({
      dispatch: (raise, command) => middleware.intercept(raise, command, next),
    }),
    bus,
  );
}

/** {@link simpleCommandBusBuilder} が返すビルダー */
export type SimpleCommandBusBuilder = {
  /**
   * コマンドの `type` にハンドラーを登録した新しいビルダーを返す
   *
   * 同じ `type` を重複して登録すると例外を投げる(構成の誤りのため)。
   */
  register<C extends Command>(type: C['type'], handler: CommandHandler<C>): SimpleCommandBusBuilder;
  /** 登録済みのハンドラーでコマンドバスを作る */
  build(): CommandBus;
};

/**
 * コマンドの `type` でハンドラーを選ぶコマンドバスのビルダーを返す
 *
 * ```ts
 * const commandBus = simpleCommandBusBuilder()
 *   .register('CreateCounter', createCounterHandler)
 *   .register('IncrementCounter', incrementCounterHandler)
 *   .build();
 * ```
 *
 * 登録されていない `type` のコマンドは {@link HandlerNotFound} を raise する。
 */
export function simpleCommandBusBuilder(): SimpleCommandBusBuilder {
  return builder(new Map());
}

// ハンドラーはコマンドの型ごとに異なるため、レジストリでは型を消して保持する。
// type をキーに登録時と同じハンドラーを取り出すので、dispatch で結果の型を戻してよい
type AnyCommandHandler = (raise: Raise<DomainError>, command: Command) => unknown;

function builder(handlers: ReadonlyMap<string, AnyCommandHandler>): SimpleCommandBusBuilder {
  return {
    register: (type, handler) => {
      if (handlers.has(type)) {
        throw new Error(`コマンドタイプ ${type} のハンドラーは既に登録されています`);
      }
      return builder(new Map(handlers).set(type, handler as AnyCommandHandler));
    },
    build: () => ({
      dispatch: async <R extends CommandResult>(
        raise: Raise<DomainError>,
        command: Command<string, R>,
      ) => {
        const handler = ensureNotNull(
          raise,
          handlers.get(command.type),
          (): HandlerNotFound => ({ type: 'HandlerNotFound', commandType: command.type }),
        );
        return (await handler(raise, command)) as R;
      },
    }),
  };
}
