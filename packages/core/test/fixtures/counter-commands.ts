// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/CounterCommands.kt
import {
  type Awe,
  type Command,
  type CommandHandler,
  type CommandId,
  type CommandMetadata,
  createCommand,
  ensureNotNull,
} from '../../src/index.ts';
import { type Counter, type CounterEvent, CounterId, createCounter, increment } from './counter.ts';

/** テスト用コマンド: カウンター作成 */
export type CreateCounterCommand = Command<'CreateCounter', Awe<Counter, CounterEvent>> & {
  readonly counterId: CounterId;
  readonly initialValue: number;
};

/** テスト用コマンド: カウンターインクリメント */
export type IncrementCounterCommand = Command<'IncrementCounter', Awe<Counter, CounterEvent>> & {
  readonly counterId: CounterId;
  readonly amount: number;
};

/** テスト用エラー */
export type CounterNotFound = { readonly type: 'CounterNotFound'; readonly counterId: CounterId };

type CommandOptions = { readonly commandId?: CommandId; readonly metadata?: CommandMetadata };

/** 移植元のデフォルト引数(counterId は新規生成、initialValue = 0)に合わせたコマンドを作る */
export const createCounterCommand = ({
  counterId = CounterId.generate(),
  initialValue = 0,
  ...options
}: { readonly counterId?: CounterId; readonly initialValue?: number } & CommandOptions = {}) =>
  createCommand<CreateCounterCommand>({
    type: 'CreateCounter',
    counterId,
    initialValue,
    ...options,
  });

/** 移植元のデフォルト引数(amount = 1)に合わせたコマンドを作る */
export const incrementCounterCommand = ({
  counterId,
  amount = 1,
  ...options
}: { readonly counterId: CounterId; readonly amount?: number } & CommandOptions) =>
  createCommand<IncrementCounterCommand>({
    type: 'IncrementCounter',
    counterId,
    amount,
    ...options,
  });

/** テスト用ハンドラー: カウンター作成 */
export const createCounterHandler: CommandHandler<CreateCounterCommand> = (_raise, command) =>
  createCounter(command.counterId, command.initialValue);

/**
 * テスト用ハンドラー: カウンターインクリメント
 *
 * `counters` にあるカウンターをインクリメントし、結果で置き換える。無ければ CounterNotFound を raise する。
 */
export const incrementCounterHandler =
  (counters = new Map<CounterId, Counter>()): CommandHandler<IncrementCounterCommand> =>
  (raise, command) => {
    const counter = ensureNotNull(
      raise,
      counters.get(command.counterId),
      (): CounterNotFound => ({ type: 'CounterNotFound', counterId: command.counterId }),
    );
    const result = increment(counter, command.amount);
    counters.set(command.counterId, result.aggregate);
    return result;
  };
