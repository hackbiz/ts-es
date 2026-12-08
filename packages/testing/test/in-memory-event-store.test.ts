// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/InMemoryEventStore.kt
// (移植元に専用テストはない。EventStore の契約として振る舞いを検証する)
import {
  createEventSerializer,
  defineEvent,
  type EventEnvelope,
  type EventOf,
  type EventStore,
  either,
  eventEnvelope,
} from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createInMemoryEventStore } from '../src/index.ts';

const Noted = defineEvent({ type: 'note.added', schema: z.object({ text: z.string() }) });
type Noted = EventOf<typeof Noted>;
const serializer = createEventSerializer([Noted]);

const envelope = (aggregateId: string, text: string, occurredAt?: Date): EventEnvelope<Noted> =>
  eventEnvelope({
    payload: { type: 'note.added', text },
    aggregateId,
    aggregateType: 'Note',
    ...(occurredAt !== undefined && { occurredAt }),
  });

const append = (
  store: EventStore,
  aggregateId: string,
  envelopes: readonly EventEnvelope[],
  expectedVersion: number,
  aggregateType = 'Note',
) => either((raise) => store.append(raise, aggregateId, aggregateType, envelopes, expectedVersion));

const appendOk = async (...args: Parameters<typeof append>) => {
  const result = await append(...args);
  if (!result.ok) expect.fail(`保存に失敗しました: ${JSON.stringify(result.error)}`);
  return result.value;
};

describe('append', () => {
  it('イベントを保存し、新しいバージョンと保存したイベントを返す', async () => {
    const store = createInMemoryEventStore(serializer);
    const first = envelope('a', 'one');
    const second = envelope('a', 'two');

    const result = await appendOk(store, 'a', [first, second], 0);

    expect(result.newVersion).toBe(2);
    expect(result.globalPosition).toBe(2);
    expect(result.storedEvents).toEqual([
      {
        eventId: first.eventId,
        aggregateId: 'a',
        aggregateType: 'Note',
        eventType: 'note.added',
        payload: serializer.serialize(first.payload),
        metadata: serializer.serializeMetadata(first.metadata),
        occurredAt: first.occurredAt,
        globalPosition: 1,
        aggregateVersion: 1,
        schemaVersion: 1,
      },
      expect.objectContaining({ eventId: second.eventId, globalPosition: 2, aggregateVersion: 2 }),
    ]);
  });

  it('期待バージョンが現在のバージョンと異なれば OptimisticLockError を raise し、何も保存しない', async () => {
    const store = createInMemoryEventStore(serializer);
    await appendOk(store, 'a', [envelope('a', 'one')], 0);

    const result = await append(store, 'a', [envelope('a', 'two')], 0);

    expect(result).toEqual({
      ok: false,
      error: {
        type: 'OptimisticLockError',
        aggregateId: 'a',
        expectedVersion: 0,
        actualVersion: 1,
      },
    });
    expect(await store.getAggregateVersion('a')).toBe(1);
    expect(await store.findByAggregateId('a')).toHaveLength(1);
  });

  it('グローバルポジションは集約をまたいで単調に増える', async () => {
    const store = createInMemoryEventStore(serializer);

    await appendOk(store, 'a', [envelope('a', 'one')], 0);
    const result = await appendOk(store, 'b', [envelope('b', 'two')], 0);

    expect(result.storedEvents.map((event) => event.globalPosition)).toEqual([2]);
    expect(await store.getLatestGlobalPosition()).toBe(2);
  });
});

describe('検索', () => {
  const setup = async () => {
    const store = createInMemoryEventStore(serializer);
    await appendOk(store, 'a', [envelope('a', 'a1', new Date('2024-01-01T00:00:00Z'))], 0);
    await appendOk(store, 'b', [envelope('b', 'b1')], 0, 'Other');
    await appendOk(store, 'a', [envelope('a', 'a2', new Date('2024-02-01T00:00:00Z'))], 1);
    await appendOk(store, 'a', [envelope('a', 'a3', new Date('2024-03-01T00:00:00Z'))], 2);
    return store;
  };
  const texts = (events: readonly { readonly payload: Uint8Array; readonly eventType: string }[]) =>
    events.map((event) => serializer.deserialize(event.payload, event.eventType, 1).text);

  it('getAggregateVersion は保存がなければ 0', async () => {
    const store = await setup();

    expect(await store.getAggregateVersion('a')).toBe(3);
    expect(await store.getAggregateVersion('missing')).toBe(0);
  });

  it('findByAggregateId は fromVersion より後のイベントを返す', async () => {
    const store = await setup();

    expect(texts(await store.findByAggregateId('a'))).toEqual(['a1', 'a2', 'a3']);
    expect(texts(await store.findByAggregateId('a', 1))).toEqual(['a2', 'a3']);
    expect(await store.findByAggregateId('missing')).toEqual([]);
  });

  it('findAll はグローバル順に fromPosition より後のイベントを limit 件まで返す', async () => {
    const store = await setup();

    expect(texts(await store.findAll())).toEqual(['a1', 'b1', 'a2', 'a3']);
    expect(texts(await store.findAll(1, 2))).toEqual(['b1', 'a2']);
  });

  it('findByAggregateType は指定した集約タイプのイベントだけを返す', async () => {
    const store = await setup();

    expect(texts(await store.findByAggregateType('Note'))).toEqual(['a1', 'a2', 'a3']);
    expect(texts(await store.findByAggregateType('Note', 2, 1))).toEqual(['a2']);
  });

  it('findByAggregateIdUntil は指定時刻以前に発生したイベントを返す', async () => {
    const store = await setup();

    expect(
      texts(await store.findByAggregateIdUntil('a', new Date('2024-02-01T00:00:00Z'))),
    ).toEqual(['a1', 'a2']);
  });

  it('findByAggregateIdUntilVersion は指定バージョン以下のイベントを返す', async () => {
    const store = await setup();

    expect(texts(await store.findByAggregateIdUntilVersion('a', 2))).toEqual(['a1', 'a2']);
  });

  it('getLatestGlobalPosition はイベントがなければ 0', async () => {
    expect(await createInMemoryEventStore(serializer).getLatestGlobalPosition()).toBe(0);
  });
});
