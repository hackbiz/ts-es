// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/command/SimpleCommandBusTest.kt
import { describe, expect, it } from 'vitest';
import { type Counter, CounterId } from '../../../testing/fixtures/counter.ts';
import {
  createCounterCommand,
  createCounterHandler,
  incrementCounterCommand,
  incrementCounterHandler,
} from '../../../testing/fixtures/counter-commands.ts';
import { type DomainError, either, type Raise, simpleCommandBusBuilder } from '../../src/index.ts';

describe('dispatch', () => {
  it('登録済みハンドラーへ正常にディスパッチする', async () => {
    const commandBus = simpleCommandBusBuilder()
      .register('CreateCounter', createCounterHandler)
      .build();
    const counterId = CounterId.generate();

    const result = await either((raise: Raise<DomainError>) =>
      commandBus.dispatch(raise, createCounterCommand({ counterId, initialValue: 10 })),
    );

    expect(result.ok && result.value.aggregate).toEqual({ id: counterId, value: 10, version: 1 });
  });

  it('未登録コマンドで HandlerNotFound が raise される', async () => {
    const commandBus = simpleCommandBusBuilder().build();

    const result = await either((raise: Raise<DomainError>) =>
      commandBus.dispatch(raise, createCounterCommand()),
    );

    expect(result).toEqual({
      ok: false,
      error: { type: 'HandlerNotFound', commandType: 'CreateCounter' },
    });
  });

  it('複数ハンドラー登録時に正しいハンドラーにルーティングする', async () => {
    const counterId = CounterId.generate();
    const counters = new Map<CounterId, Counter>();
    const commandBus = simpleCommandBusBuilder()
      .register('CreateCounter', createCounterHandler)
      .register('IncrementCounter', incrementCounterHandler(counters))
      .build();

    const created = await either((raise: Raise<DomainError>) =>
      commandBus.dispatch(raise, createCounterCommand({ counterId, initialValue: 5 })),
    );
    if (!created.ok) return expect.fail(`作成に失敗しました: ${JSON.stringify(created.error)}`);
    expect(created.value.aggregate.value).toBe(5);

    // increment ハンドラーのストアに追加する
    counters.set(counterId, created.value.aggregate);

    const incremented = await either((raise: Raise<DomainError>) =>
      commandBus.dispatch(raise, incrementCounterCommand({ counterId, amount: 3 })),
    );
    expect(incremented.ok && incremented.value.aggregate.value).toBe(8);
  });

  it('ハンドラー内の DomainError が raise 経由で伝搬する', async () => {
    const commandBus = simpleCommandBusBuilder()
      .register('IncrementCounter', incrementCounterHandler())
      .build();
    const counterId = CounterId.generate();

    const result = await either((raise: Raise<DomainError>) =>
      commandBus.dispatch(raise, incrementCounterCommand({ counterId })),
    );

    expect(result).toEqual({ ok: false, error: { type: 'CounterNotFound', counterId } });
  });

  it('非同期のハンドラーの結果を待って返す', async () => {
    const commandBus = simpleCommandBusBuilder()
      .register('CreateCounter', async (raise, command: ReturnType<typeof createCounterCommand>) =>
        createCounterHandler(raise, command),
      )
      .build();

    const result = await either((raise: Raise<DomainError>) =>
      commandBus.dispatch(raise, createCounterCommand({ initialValue: 3 })),
    );

    expect(result.ok && result.value.aggregate.value).toBe(3);
  });
});

describe('builder', () => {
  it('重複登録時に例外が投げられる', () => {
    const builder = simpleCommandBusBuilder().register('CreateCounter', createCounterHandler);

    expect(() => builder.register('CreateCounter', createCounterHandler)).toThrow(/CreateCounter/);
  });

  it('build 後の登録は構築済みのバスに影響しない', async () => {
    const builder = simpleCommandBusBuilder();
    const commandBus = builder.build();
    builder.register('CreateCounter', createCounterHandler);

    const result = await either((raise: Raise<DomainError>) =>
      commandBus.dispatch(raise, createCounterCommand()),
    );

    expect(result.ok).toBe(false);
  });
});
