// 移植元:
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/versioning/EventVersioningIntegrationTest.kt
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/versioning/RepositoryUpcastRegressionTest.kt
import { createInMemoryEventStore } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  Counter,
  type CounterEvent,
  CounterId,
  counterEventSerializer,
} from '../../../../testing/fixtures/counter.ts';
import {
  createEventSourcedRepository,
  createEventUpcasterChain,
  createVersionedEventSerializer,
  type EventStore,
  type EventUpcaster,
  either,
  eventEnvelope,
} from '../../../src/index.ts';

const append = async (eventStore: EventStore, aggregateId: string, payload: CounterEvent) => {
  const result = await either((raise) =>
    eventStore.append(
      raise,
      aggregateId,
      'Counter',
      [eventEnvelope({ payload, aggregateId, aggregateType: 'Counter' })],
      0,
    ),
  );
  expect(result.ok).toBe(true);
};

const created = (counterId: CounterId, initialValue: number): CounterEvent => ({
  type: 'CounterCreated',
  counterId,
  initialValue,
});

/** CounterCreated の initialValue を 10 → 20 にするアップキャスター */
const doubling: EventUpcaster = {
  eventType: 'CounterCreated',
  fromVersion: 1,
  toVersion: 2,
  upcast: (oldPayload) => oldPayload.replace('"initialValue":10', '"initialValue":20'),
};

describe('InMemoryEventStore との統合', () => {
  it('v1 イベントを保存 → アップキャスター登録 → v2 として読み出し', async () => {
    // 最初はアップキャスターなしでイベント保存(v1)
    const storeV1 = createInMemoryEventStore(counterEventSerializer);
    await append(storeV1, 'counter-1', created(CounterId.generate(), 10));

    const storedEvents = await storeV1.findByAggregateId('counter-1');
    expect(storedEvents.map((event) => event.schemaVersion)).toEqual([1]);

    const versioned = createVersionedEventSerializer(
      counterEventSerializer,
      createEventUpcasterChain([doubling]),
    );
    const [stored] = storedEvents;
    if (stored === undefined) expect.fail('イベントが保存されていません');

    expect(versioned.deserializeStoredEvent(stored)).toMatchObject({ initialValue: 20 });
  });

  it('新イベントが最新バージョンで保存されること', async () => {
    const chain = createEventUpcasterChain([{ ...doubling, upcast: (oldPayload) => oldPayload }]);
    const store = createInMemoryEventStore(
      createVersionedEventSerializer(counterEventSerializer, chain),
    );

    await append(store, 'counter-1', created(CounterId.generate(), 5));

    const storedEvents = await store.findByAggregateId('counter-1');
    expect(storedEvents.map((event) => event.schemaVersion)).toEqual([2]);
  });

  it('v1 と v2 のイベントが混在する場合の正常動作', async () => {
    // Phase 1: v1 で CounterCreated を保存
    const storeV1 = createInMemoryEventStore(counterEventSerializer);
    await append(storeV1, 'counter-1', created(CounterId.generate(), 10));

    // Phase 2: アップキャスターを登録したシリアライザで CounterIncremented を保存
    // (CounterIncremented にはアップキャスター未登録なので schemaVersion=1)
    const versioned = createVersionedEventSerializer(
      counterEventSerializer,
      createEventUpcasterChain([doubling]),
    );
    const storeV2 = createInMemoryEventStore(versioned);
    const increment: CounterEvent = {
      type: 'CounterIncremented',
      counterId: CounterId.generate(),
      amount: 5,
    };
    await append(storeV2, 'counter-2', increment);

    const [incremented] = await storeV2.findByAggregateId('counter-2');
    const [v1Created] = await storeV1.findByAggregateId('counter-1');
    if (incremented === undefined || v1Created === undefined) {
      expect.fail('イベントが保存されていません');
    }
    expect(incremented.schemaVersion).toBe(1);

    // v1 の CounterCreated はアップキャストされ、CounterIncremented はそのまま読める
    expect(versioned.deserializeStoredEvent(v1Created)).toMatchObject({ initialValue: 20 });
    expect(versioned.deserializeStoredEvent(incremented)).toEqual(increment);
  });
});

// 二重アップキャストの回帰テスト(移植元 2026-06-11 レビュー Critical #4)。
// リポジトリが StoredEvent.schemaVersion を渡すことで、アップキャストは「保存バージョン → 最新」の
// 一度だけ適用される
describe('リポジトリとアップキャストの統合', () => {
  // initialValue を2倍にするアップキャスター。再適用されると 10→20→40 と値が変わるため、
  // 適用回数の誤りを検出できる
  const doubleUpcaster: EventUpcaster = {
    eventType: 'CounterCreated',
    fromVersion: 1,
    toVersion: 2,
    upcast: (oldPayload) =>
      oldPayload.includes('"initialValue":10')
        ? oldPayload.replace('"initialValue":10', '"initialValue":20')
        : oldPayload.replace('"initialValue":20', '"initialValue":40'),
  };

  it('v1 で保存されたイベントはリプレイ時に一度だけアップキャストされる', async () => {
    const id = CounterId.generate();
    // v1 時代のストア(アップキャスターなし)に保存
    const store = createInMemoryEventStore(counterEventSerializer);
    await append(store, id, created(id, 10));

    // アップキャスター登録後のリポジトリで読む
    const versioned = createVersionedEventSerializer(
      counterEventSerializer,
      createEventUpcasterChain([doubleUpcaster]),
    );
    const repository = createEventSourcedRepository({
      eventStore: store,
      serializer: versioned,
      aggregate: Counter,
    });

    // 10 → 20(一度だけ)。二重適用なら 40 になる
    const result = await either((raise) => repository.findById(raise, id));
    expect(result).toEqual({ ok: true, value: { id, value: 20, version: 1 } });
  });

  it('最新バージョンで保存されたイベントはリプレイ時にアップキャストされない', async () => {
    const id = CounterId.generate();
    const versioned = createVersionedEventSerializer(
      counterEventSerializer,
      createEventUpcasterChain([doubleUpcaster]),
    );
    // 最新バージョン(v2)として保存される
    const store = createInMemoryEventStore(versioned);
    await append(store, id, created(id, 10));
    expect((await store.findByAggregateId(id)).map((event) => event.schemaVersion)).toEqual([2]);

    const repository = createEventSourcedRepository({
      eventStore: store,
      serializer: versioned,
      aggregate: Counter,
    });

    // v2 保存なのでアップキャストは適用されず 10 のまま
    const result = await either((raise) => repository.findById(raise, id));
    expect(result).toEqual({ ok: true, value: { id, value: 10, version: 1 } });
  });
});
