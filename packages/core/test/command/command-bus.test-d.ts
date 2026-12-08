import { describe, expectTypeOf, it } from 'vitest';
import {
  type Counter,
  type CounterEvent,
  CounterId,
  createCounter,
} from '../../../testing/fixtures/counter.ts';
import {
  type CreateCounterCommand,
  createCounterCommand,
  createCounterHandler,
} from '../../../testing/fixtures/counter-commands.ts';
import {
  type Awe,
  type Command,
  type CommandHandler,
  createCommand,
  type DomainError,
  either,
  type Raise,
  type Result,
  simpleCommandBusBuilder,
} from '../../src/index.ts';

const bus = simpleCommandBusBuilder().register('CreateCounter', createCounterHandler).build();

describe('CommandBus.dispatch', () => {
  it('戻り値の型がコマンドの型から推論される', () => {
    const result = either((raise: Raise<DomainError>) =>
      bus.dispatch(raise, createCounterCommand()),
    );

    expectTypeOf(result).toEqualTypeOf<Promise<Result<DomainError, Awe<Counter, CounterEvent>>>>();
  });

  it('コマンドでないオブジェクトは渡せない', () => {
    either((raise: Raise<DomainError>) =>
      // @ts-expect-error commandId と metadata がない
      bus.dispatch(raise, { type: 'CreateCounter' }),
    );
  });

  it('呼び出し元より狭いエラー型の Raise は渡せない', () => {
    type CounterNotFound = { readonly type: 'CounterNotFound' };
    either((raise: Raise<CounterNotFound>) =>
      // @ts-expect-error ハンドラーは任意の DomainError を raise しうる
      bus.dispatch(raise, createCounterCommand()),
    );
  });
});

describe('CommandHandler', () => {
  it('コマンドの結果型を返さなければならない', () => {
    expectTypeOf<() => string>().not.toExtend<CommandHandler<CreateCounterCommand>>();
    expectTypeOf<() => Awe<Counter, CounterEvent>>().toExtend<
      CommandHandler<CreateCounterCommand>
    >();
  });

  it('非同期に結果を返してもよい', () => {
    expectTypeOf<() => Promise<Awe<Counter, CounterEvent>>>().toExtend<
      CommandHandler<CreateCounterCommand>
    >();
  });
});

describe('simpleCommandBusBuilder.register', () => {
  it('登録するコマンドタイプはハンドラーのコマンドの type と一致しなければならない', () => {
    // @ts-expect-error 'IncrementCounter' は createCounterHandler のコマンドではない
    simpleCommandBusBuilder().register('IncrementCounter', createCounterHandler);
  });

  it('ハンドラーの引数の型からコマンドを推論する', () => {
    simpleCommandBusBuilder().register('CreateCounter', (_raise, command: CreateCounterCommand) => {
      expectTypeOf(command.initialValue).toEqualTypeOf<number>();
      return createCounter(command.counterId, command.initialValue);
    });
  });
});

describe('Command', () => {
  it('結果型は Awe でなければならない', () => {
    // @ts-expect-error 結果型は集約(id を持つ)とイベントの Awe
    expectTypeOf<Command<'Invalid', string>>().not.toBeNever();
  });
});

describe('createCommand', () => {
  it('commandId と metadata を省略でき、指定したコマンドの型を返す', () => {
    const command = createCommand<CreateCounterCommand>({
      type: 'CreateCounter',
      counterId: CounterId.generate(),
      initialValue: 0,
    });

    expectTypeOf(command).toEqualTypeOf<CreateCounterCommand>();
  });

  it('コマンドのフィールドと type は省略・取り違えできない', () => {
    // @ts-expect-error initialValue がない
    createCommand<CreateCounterCommand>({ type: 'CreateCounter', counterId: CounterId.generate() });
    createCommand<CreateCounterCommand>({
      // @ts-expect-error type が異なる
      type: 'IncrementCounter',
      counterId: CounterId.generate(),
      initialValue: 0,
    });
  });
});
