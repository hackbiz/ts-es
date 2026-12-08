// Counter で「定義 → コマンド → イベントストアへの保存 → リポジトリからの再構築」を縦に通す
// ユースケースは framework-test-support の CounterCommands.kt(IncrementCounterCommandHandler)に対応する
// 保存はコマンドバス・ディスパッチャ(P2)の代わりに EventStore.append を直接呼ぶ
import { createInMemoryEventStore } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  Counter,
  type CounterEvent,
  CounterId,
  counterEventSerializer,
  createCounter,
  increment,
} from '../../testing/fixtures/counter.ts';
import {
  type AggregateNotFound,
  type Awe,
  createEventSourcedRepository,
  type DomainError,
  type EventStore,
  either,
  ensureNotNull,
  eventEnvelope,
  expectedVersion,
  type Raise,
} from '../src/index.ts';

const setup = () => {
  const eventStore = createInMemoryEventStore(counterEventSerializer);
  const repository = createEventSourcedRepository({
    eventStore,
    serializer: counterEventSerializer,
    aggregate: Counter,
  });
  return { eventStore, repository };
};

const save = (raise: Raise<DomainError>, eventStore: EventStore, awe: Awe<Counter, CounterEvent>) =>
  eventStore.append(
    raise,
    awe.aggregate.id,
    Counter.type,
    awe.events.map((payload) =>
      eventEnvelope({ payload, aggregateId: awe.aggregate.id, aggregateType: Counter.type }),
    ),
    expectedVersion(awe),
  );

const incrementCounter = async (
  raise: Raise<DomainError>,
  { eventStore, repository }: ReturnType<typeof setup>,
  counterId: CounterId,
  amount: number,
): Promise<Counter> => {
  const counter = ensureNotNull(
    raise,
    await repository.findById(raise, counterId),
    (): AggregateNotFound => ({
      type: 'AggregateNotFound',
      aggregateId: counterId,
      aggregateType: Counter.type,
    }),
  );
  const result = increment(counter, amount);
  await save(raise, eventStore, result);
  return result.aggregate;
};

describe('Counter の縦断フロー', () => {
  it('作成・保存したカウンターにコマンドを適用し、保存済みイベントから同じ状態を再構築できる', async () => {
    const context = setup();
    const id = CounterId.generate();

    const result = await either(async (raise: Raise<DomainError>) => {
      await save(raise, context.eventStore, createCounter(id, 10));
      await incrementCounter(raise, context, id, 5);
      return incrementCounter(raise, context, id, 2);
    });

    expect(result).toEqual({ ok: true, value: { id, value: 17, version: 3 } });
    expect(
      await either((raise: Raise<DomainError>) => context.repository.findById(raise, id)),
    ).toEqual({ ok: true, value: { id, value: 17, version: 3 } });
  });

  it('存在しないカウンターへのコマンドは AggregateNotFound になる', async () => {
    const context = setup();
    const id = CounterId.generate();

    const result = await either((raise: Raise<DomainError>) =>
      incrementCounter(raise, context, id, 1),
    );

    expect(result).toEqual({
      ok: false,
      error: { type: 'AggregateNotFound', aggregateId: id, aggregateType: 'Counter' },
    });
  });

  it('古いバージョンの集約から保存すると OptimisticLockError になる', async () => {
    const context = setup();
    const id = CounterId.generate();
    const createdCounter = createCounter(id, 0);

    const result = await either(async (raise: Raise<DomainError>) => {
      await save(raise, context.eventStore, createdCounter);
      await incrementCounter(raise, context, id, 1);
      // 1 件目の保存直後の集約(version 1)に対するコマンドを保存する
      return save(raise, context.eventStore, increment(createdCounter.aggregate, 1));
    });

    expect(result).toEqual({
      ok: false,
      error: { type: 'OptimisticLockError', aggregateId: id, expectedVersion: 1, actualVersion: 2 },
    });
  });
});
