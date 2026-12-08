// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/command/CommandBusMiddlewareTest.kt
import { describe, expect, it } from 'vitest';
import {
  createCounterCommand,
  createCounterHandler,
} from '../../../testing/fixtures/counter-commands.ts';
import {
  type CommandBusMiddleware,
  type DomainError,
  either,
  type Raise,
  simpleCommandBusBuilder,
  withMiddleware,
} from '../../src/index.ts';

const counterBus = () =>
  simpleCommandBusBuilder().register('CreateCounter', createCounterHandler).build();

/** 前後に名前を記録するミドルウェア */
const recording = (log: string[], name: string): CommandBusMiddleware => ({
  intercept: async (raise, command, next) => {
    log.push(`${name}-before:${command.type}`);
    const result = await next.dispatch(raise, command);
    log.push(`${name}-after:${command.type}`);
    return result;
  },
});

describe('withMiddleware', () => {
  it('ミドルウェアが実行される', async () => {
    const log: string[] = [];
    const bus = withMiddleware(counterBus(), recording(log, 'm'));

    const result = await either((raise: Raise<DomainError>) =>
      bus.dispatch(raise, createCounterCommand({ initialValue: 1 })),
    );

    expect(result.ok).toBe(true);
    expect(log).toEqual(['m-before:CreateCounter', 'm-after:CreateCounter']);
  });

  it('ミドルウェアは先頭から順に実行される(outermost first)', async () => {
    const log: string[] = [];
    const bus = withMiddleware(counterBus(), recording(log, 'outer'), recording(log, 'inner'));

    await either((raise: Raise<DomainError>) => bus.dispatch(raise, createCounterCommand()));

    expect(log).toEqual([
      'outer-before:CreateCounter',
      'inner-before:CreateCounter',
      'inner-after:CreateCounter',
      'outer-after:CreateCounter',
    ]);
  });

  it('ミドルウェアから raise したエラーが呼び出し元に届く', async () => {
    type MiddlewareError = { readonly type: 'MiddlewareError'; readonly reason: string };
    const error: MiddlewareError = { type: 'MiddlewareError', reason: 'rejected' };
    const reject: CommandBusMiddleware = { intercept: async (raise) => raise(error) };
    const bus = withMiddleware(counterBus(), reject);

    const result = await either((raise: Raise<DomainError>) =>
      bus.dispatch(raise, createCounterCommand()),
    );

    expect(result).toEqual({ ok: false, error });
  });

  it('ミドルウェアなしでは元のバスと同じ結果を返す', async () => {
    const bus = withMiddleware(counterBus());

    const result = await either((raise: Raise<DomainError>) =>
      bus.dispatch(raise, createCounterCommand({ initialValue: 7 })),
    );

    expect(result.ok && result.value.aggregate.value).toBe(7);
  });
});
