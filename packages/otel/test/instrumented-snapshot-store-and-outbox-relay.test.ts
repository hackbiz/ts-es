// 移植元:
// - framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/InstrumentedSnapshotStore.kt
// - framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/InstrumentedOutboxRelay.kt
// (移植元には単体テストが無いため、ドキュメントのメトリクス一覧の契約を検証する)
import { aggregateSnapshot, createOutboxRelay, outboxEntry } from '@ts-es/core';
import {
  createInMemoryOutboxStore,
  createInMemorySnapshotStore,
  createRecordingEventPublisher,
} from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { createInstrumentedOutboxRelay, createInstrumentedSnapshotStore } from '../src/index.ts';
import { createTestMetrics } from './support/otel.ts';

const prefix = 'es';

describe('InstrumentedSnapshotStore', () => {
  const setup = () => {
    const { meterProvider, metrics } = createTestMetrics();
    const store = createInstrumentedSnapshotStore(createInMemorySnapshotStore(), {
      meter: meterProvider.getMeter('test'),
      prefix,
      tags: { app: 'myapp' },
    });
    return { store, metrics };
  };

  it('保存すると snapshot.created が記録される', async () => {
    const { store, metrics } = setup();

    await store.save(
      aggregateSnapshot({ aggregateId: 'a1', aggregateType: 'Counter', version: 3, state: {} }),
    );

    expect(
      await metrics.counter(`${prefix}.snapshot.created`, {
        aggregate_type: 'Counter',
        app: 'myapp',
      }),
    ).toBe(1);
  });

  it('読み込みのヒットとミスが記録される', async () => {
    const { store, metrics } = setup();
    await store.save(
      aggregateSnapshot({ aggregateId: 'a1', aggregateType: 'Counter', version: 3, state: {} }),
    );

    expect((await store.load('a1', 'Counter'))?.version).toBe(3);
    expect(await store.load('missing', 'Counter')).toBeUndefined();
    expect(await store.load('missing', 'Counter')).toBeUndefined();

    expect(await metrics.counter(`${prefix}.snapshot.hit`, { aggregate_type: 'Counter' })).toBe(1);
    expect(await metrics.counter(`${prefix}.snapshot.miss`, { aggregate_type: 'Counter' })).toBe(2);
  });

  it('計測しないメソッドはそのまま委譲する', async () => {
    const { store } = setup();
    await store.save(
      aggregateSnapshot({ aggregateId: 'a1', aggregateType: 'Counter', version: 3, state: {} }),
    );

    expect(await store.loadVersion('a1', 'Counter')).toBe(3);
    await store.delete('a1', 'Counter');
    expect(await store.loadVersion('a1', 'Counter')).toBeUndefined();
    await store.save(
      aggregateSnapshot({
        aggregateId: 'a2',
        aggregateType: 'Counter',
        version: 1,
        state: {},
        createdAt: new Date(0),
      }),
    );
    await store.deleteOlderThan(new Date(1));
    expect(await store.loadVersion('a2', 'Counter')).toBeUndefined();
  });
});

describe('InstrumentedOutboxRelay', () => {
  const entry = (aggregateId: string) =>
    outboxEntry({
      aggregateId,
      aggregateType: 'Counter',
      eventType: 'CounterCreated',
      payload: new Uint8Array(),
      metadata: new Uint8Array(),
      topic: 'test-topic',
      partitionKey: aggregateId,
    });

  const setup = () => {
    const { meterProvider, metrics } = createTestMetrics();
    const outboxStore = createInMemoryOutboxStore();
    const relay = createInstrumentedOutboxRelay(
      createOutboxRelay({ outboxStore, eventPublisher: createRecordingEventPublisher() }),
      { meter: meterProvider.getMeter('test'), prefix },
    );
    return { relay, outboxStore, metrics };
  };

  it('processOnce の所要時間と配信したイベント数が記録される', async () => {
    const { relay, outboxStore, metrics } = setup();
    await outboxStore.saveAll([entry('a1'), entry('a2')]);

    expect(await relay.processOnce()).toBe(2);

    expect((await metrics.histogram(`${prefix}.outbox.process.duration`))?.count).toBe(1);
    expect(await metrics.counter(`${prefix}.outbox.events.published`)).toBe(2);
  });

  it('配信が無ければ outbox.events.published を増やさない', async () => {
    const { relay, metrics } = setup();

    expect(await relay.processOnce()).toBe(0);

    expect((await metrics.histogram(`${prefix}.outbox.process.duration`))?.count).toBe(1);
    expect(await metrics.counter(`${prefix}.outbox.events.published`)).toBeUndefined();
  });

  it('start / stop / isRunning を委譲する', async () => {
    const { relay } = setup();

    relay.start();
    expect(relay.isRunning).toBe(true);
    await relay.stop();
    expect(relay.isRunning).toBe(false);
  });
});
