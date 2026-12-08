// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/command/EventDispatchMiddlewareTest.kt
import { describe, expect, it } from 'vitest';
import { Counter, CounterId, increment } from '../../../testing/fixtures/counter.ts';
import {
  createCounterCommand,
  createCounterHandler,
  type IncrementCounterCommand,
  incrementCounterCommand,
} from '../../../testing/fixtures/counter-commands.ts';
import {
  type CommandHandler,
  commandMetadata,
  createEventDispatchMiddleware,
  type DomainError,
  type DomainEvent,
  type EventDispatcher,
  type EventMetadata,
  either,
  type Raise,
  simpleCommandBusBuilder,
  withMiddleware,
} from '../../src/index.ts';

type DispatchCall = {
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly events: readonly DomainEvent[];
  readonly expectedVersion: number;
  readonly metadata: EventMetadata | undefined;
};

/** 呼び出しを記録する EventDispatcher */
const recordingEventDispatcher = (log: DispatchCall[]): EventDispatcher => ({
  dispatch: async (_raise, aggregateId, aggregateType, events, expectedVersion, metadata) => {
    log.push({ aggregateId, aggregateType, events, expectedVersion, metadata });
    return { newVersion: expectedVersion + events.length, globalPosition: 0, storedEvents: [] };
  },
});

const createBus = (dispatched: DispatchCall[]) =>
  withMiddleware(
    simpleCommandBusBuilder().register('CreateCounter', createCounterHandler).build(),
    createEventDispatchMiddleware(recordingEventDispatcher(dispatched)),
  );

describe('createEventDispatchMiddleware', () => {
  it('Awe を返したコマンドのイベントがディスパッチされる', async () => {
    const dispatched: DispatchCall[] = [];
    const counterId = CounterId.generate();

    const result = await either((raise: Raise<DomainError>) =>
      createBus(dispatched).dispatch(raise, createCounterCommand({ counterId, initialValue: 5 })),
    );

    expect(result.ok && result.value.aggregate.value).toBe(5);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.aggregateId).toBe(counterId);
    expect(dispatched[0]?.aggregateType).toBe('Counter');
    expect(dispatched[0]?.events).toHaveLength(1);
  });

  it('expectedVersion が正しく計算される(新規集約: version = 1, events = 1 → 0)', async () => {
    const dispatched: DispatchCall[] = [];

    await either((raise: Raise<DomainError>) =>
      createBus(dispatched).dispatch(raise, createCounterCommand({ initialValue: 0 })),
    );

    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.expectedVersion).toBe(0);
  });

  it('expectedVersion が正しく計算される(既存集約: version = N + events.length)', async () => {
    const dispatched: DispatchCall[] = [];
    // version = 3 のカウンターをインクリメントするハンドラー
    const counterId = CounterId.generate();
    const existing = Counter.reconstitute([
      { type: 'CounterCreated', counterId, initialValue: 10 },
      { type: 'CounterIncremented', counterId, amount: 0 },
      { type: 'CounterIncremented', counterId, amount: 0 },
    ]);
    if (existing === undefined) return expect.fail('カウンターを復元できませんでした');
    const handler: CommandHandler<IncrementCounterCommand> = (_raise, command) =>
      increment(existing, command.amount);
    const bus = withMiddleware(
      simpleCommandBusBuilder().register('IncrementCounter', handler).build(),
      createEventDispatchMiddleware(recordingEventDispatcher(dispatched)),
    );

    await either((raise: Raise<DomainError>) =>
      bus.dispatch(raise, incrementCounterCommand({ counterId, amount: 2 })),
    );

    expect(dispatched).toHaveLength(1);
    // version = 4 (3 + 1), events.length = 1 → expectedVersion = 3
    expect(dispatched[0]?.expectedVersion).toBe(3);
  });

  it('CommandMetadata がイベントメタデータとして伝播する', async () => {
    const dispatched: DispatchCall[] = [];
    const command = createCounterCommand({
      initialValue: 1,
      metadata: commandMetadata({ correlationId: 'corr-1', userId: 'user-1' }),
    });

    await either((raise: Raise<DomainError>) => createBus(dispatched).dispatch(raise, command));

    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.metadata?.correlationId).toBe('corr-1');
    expect(dispatched[0]?.metadata?.causationId).toBe(command.commandId);
    expect(dispatched[0]?.metadata?.userId).toBe('user-1');
  });

  it('correlationId 未設定時は commandId で新規相関を開始する', async () => {
    const dispatched: DispatchCall[] = [];
    const command = createCounterCommand({ initialValue: 1 });

    await either((raise: Raise<DomainError>) => createBus(dispatched).dispatch(raise, command));

    expect(dispatched[0]?.metadata?.correlationId).toBe(command.commandId);
    expect(dispatched[0]?.metadata?.causationId).toBe(command.commandId);
  });

  it('イベントを発行しなかったコマンドはディスパッチしない', async () => {
    const dispatched: DispatchCall[] = [];
    const existing = Counter.reconstitute([
      { type: 'CounterCreated', counterId: CounterId.generate(), initialValue: 0 },
    ]);
    if (existing === undefined) return expect.fail('カウンターを復元できませんでした');
    const handler: CommandHandler<IncrementCounterCommand> = () => Counter.emit(existing);
    const bus = withMiddleware(
      simpleCommandBusBuilder().register('IncrementCounter', handler).build(),
      createEventDispatchMiddleware(recordingEventDispatcher(dispatched)),
    );

    const result = await either((raise: Raise<DomainError>) =>
      bus.dispatch(raise, incrementCounterCommand({ counterId: existing.id })),
    );

    expect(result.ok).toBe(true);
    expect(dispatched).toHaveLength(0);
  });
});
