// 移植元:
// - framework/src/commonMain/kotlin/com/oghrk/es/command/Command.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/command/SimpleCommand.kt
import type { Aggregate, Awe } from '../aggregate/aggregate.ts';
import { generateUuidV7, isUuid } from '../aggregate/aggregate-id.ts';
import { type EventMetadata, eventMetadata } from '../event/envelope.ts';
import type { DomainEvent } from '../event/event.ts';

declare const commandIdBrand: unique symbol;
declare const commandResult: unique symbol;

/** コマンドID。小文字の UUID 文字列 */
export type CommandId = string & { readonly [commandIdBrand]: true };

export const CommandId = {
  /** UUIDv7 で新しいIDを生成する */
  generate: (): CommandId => brandCommandId(generateUuidV7()),
  /**
   * 保存済みの値や再送時に受け取った値からIDを作る。大文字は小文字に正規化する
   *
   * UUID として解釈できない値は例外を投げる(移植元の `CommandId.fromString` と同じ)。
   */
  unsafeFrom: (value: string): CommandId => {
    if (!isUuid(value)) {
      throw new Error(`CommandId の値が UUID の形式ではありません: ${value}`);
    }
    return brandCommandId(value);
  },
};

// ブランドは型上のものなので、実体は正規化した UUID 文字列そのもの
const brandCommandId = (value: string) => value.toLowerCase() as CommandId;

/** コマンドのメタデータ */
export type CommandMetadata = {
  /** 相関ID(一連の操作を追跡) */
  readonly correlationId?: string;
  /** 因果ID(このコマンドの原因となったイベント/コマンドのID) */
  readonly causationId?: string;
  /** 操作を行ったユーザーのID */
  readonly userId?: string;
  /** コマンドのタイムスタンプ */
  readonly timestamp: Date;
  /** 追加のメタデータ */
  readonly additionalData: Readonly<Record<string, string>>;
};

/** メタデータを作る。timestamp を省略すると現在時刻、additionalData を省略すると空になる */
export function commandMetadata(init: Partial<CommandMetadata> = {}): CommandMetadata {
  return {
    ...init,
    timestamp: init.timestamp ?? new Date(),
    additionalData: init.additionalData ?? {},
  };
}

/** コマンドの結果。集約(状態は `id` を持つ)とイベントの {@link Awe} */
export type CommandResult = Awe<Aggregate<{ readonly id: string }>, DomainEvent>;

/**
 * コマンド。`type` タグ付きの readonly なプレーンオブジェクト
 *
 * `type` はコマンドバスがハンドラーを選ぶキーになる。`R` はハンドラーが返す結果の型で、
 * コマンドバスの戻り値の型はここから推論される。
 *
 * ```ts
 * type CreateCounter = Command<'CreateCounter', Awe<Counter, CounterEvent>> & {
 *   readonly counterId: CounterId;
 *   readonly initialValue: number;
 * };
 * ```
 *
 * 値は {@link createCommand} で作る。
 */
export type Command<T extends string = string, R extends CommandResult = CommandResult> = {
  readonly type: T;
  /**
   * コマンドの一意識別子
   *
   * 冪等性ミドルウェアの重複検知キーになる。再送時は同じ値を渡すこと。
   */
  readonly commandId: CommandId;
  readonly metadata: CommandMetadata;
  /** 結果の型を運ぶための型上だけのプロパティ。実行時には存在しない */
  readonly [commandResult]?: R;
};

/** コマンドの結果の型 */
export type CommandResultOf<C extends Command> = C extends Command<string, infer R> ? R : never;

/**
 * コマンドを作る。commandId(UUIDv7)と metadata を省略すると、構築時に一度だけ生成する
 *
 * ```ts
 * const command = createCommand<CreateCounter>({ type: 'CreateCounter', counterId, initialValue: 0 });
 * ```
 *
 * 冪等性チェックを効かせる場合は、再送時に同じ `commandId` を渡すこと。
 */
export function createCommand<C extends Command>(
  init: Omit<C, 'commandId' | 'metadata' | typeof commandResult> & {
    readonly commandId?: CommandId;
    readonly metadata?: CommandMetadata;
  },
): C {
  // 結果の型は型上だけのプロパティなので、実体は init に commandId と metadata を補ったもの
  return {
    ...init,
    commandId: init.commandId ?? CommandId.generate(),
    metadata: init.metadata ?? commandMetadata(),
  } as unknown as C;
}

/**
 * コマンドが発行するイベント用のメタデータに変換する
 *
 * - correlationId: コマンドから継承(未設定なら commandId で新しく開始する)
 * - causationId: 常に commandId(イベントの直接の原因はこのコマンド)
 * - userId / additionalData: コマンドから継承
 */
export function toEventMetadata(command: Command): EventMetadata {
  const { commandId, metadata } = command;
  return eventMetadata({
    correlationId: metadata.correlationId ?? commandId,
    causationId: commandId,
    ...(metadata.userId !== undefined && { userId: metadata.userId }),
    additionalData: metadata.additionalData,
  });
}
