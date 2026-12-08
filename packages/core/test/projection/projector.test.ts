// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/projection/ProjectorCanHandleTest.kt
// (Projector のデフォルトメソッドの検証は、defineProjector が補う既定値のテストとして追加した)
import { describe, expect, it } from 'vitest';
import { type CounterEvent, CounterId } from '../../../testing/fixtures/counter.ts';
import { defineProjector, defineStoredEventProjector, type StoredEvent } from '../../src/index.ts';

const storedEvent = (eventType: string): StoredEvent => ({
  eventId: 'e-1',
  aggregateId: 'a-1',
  aggregateType: 'Counter',
  eventType,
  payload: new Uint8Array(),
  metadata: new Uint8Array(),
  occurredAt: new Date(0),
  globalPosition: 1,
  aggregateVersion: 1,
  schemaVersion: 1,
});

describe('defineStoredEventProjector', () => {
  const projector = (handledEventTypes: readonly string[]) =>
    defineStoredEventProjector({ projectorId: 'p', handledEventTypes, project: async () => {} });

  it('handledEventTypes が空なら何も処理しない(Projector と同じ意味)', () => {
    expect(projector([]).canHandle(storedEvent('CounterCreated'))).toBe(false);
  });

  it('登録済みのイベントタイプのみ処理する', () => {
    const p = projector(['CounterCreated']);

    expect(p.canHandle(storedEvent('CounterCreated'))).toBe(true);
    expect(p.canHandle(storedEvent('CounterIncremented'))).toBe(false);
  });

  it('すべてのイベントを処理する場合は canHandle で明示する', () => {
    const all = defineStoredEventProjector({
      projectorId: 'all',
      handledEventTypes: [],
      canHandle: () => true,
      project: async () => {},
    });

    expect(all.canHandle(storedEvent('Anything'))).toBe(true);
  });

  it('reset の既定は何もしない', async () => {
    await expect(projector([]).reset()).resolves.toBeUndefined();
  });
});

describe('defineProjector', () => {
  it('handledEventTypes に含まれる type のイベントを処理でき、project を呼び出せる', async () => {
    const projected: CounterEvent[] = [];
    const projector = defineProjector<CounterEvent>({
      projectorId: 'counter',
      handledEventTypes: ['CounterIncremented'],
      project: async (event) => {
        projected.push(event);
      },
    });
    const incremented: CounterEvent = {
      type: 'CounterIncremented',
      counterId: CounterId.generate(),
      amount: 1,
    };

    expect(projector.projectorId).toBe('counter');
    expect(projector.handledEventTypes).toEqual(new Set(['CounterIncremented']));
    expect(projector.canHandle(incremented)).toBe(true);
    expect(projector.canHandle({ type: 'CounterDecremented' })).toBe(false);
    await projector.project(incremented);
    await expect(projector.reset()).resolves.toBeUndefined();
    expect(projected).toEqual([incremented]);
  });
});
