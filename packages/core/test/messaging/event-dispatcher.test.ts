// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/messaging/EventDispatcherAweTest.kt
// Awe.expectedVersion は aggregate.test.ts、EventEnvelope.asCausationMetadata は envelope.test.ts で検証済み
import { describe, expect, it } from 'vitest';
import { CounterId, createCounter, increment } from '../../../testing/fixtures/counter.ts';
import {
  andThen,
  dispatchAwe,
  type EventDispatcher,
  type EventMetadata,
  either,
  eventMetadata,
} from '../../src/index.ts';

type Captured = {
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly eventCount: number;
  readonly expectedVersion: number;
  readonly metadata: EventMetadata | undefined;
};

const capturingDispatcher = (captured: Captured[]): EventDispatcher => ({
  dispatch: async (_raise, aggregateId, aggregateType, events, expectedVersion, metadata) => {
    captured.push({
      aggregateId,
      aggregateType,
      eventCount: events.length,
      expectedVersion,
      metadata,
    });
    return { newVersion: expectedVersion + events.length, globalPosition: 0, storedEvents: [] };
  },
});

describe('dispatchAwe', () => {
  it('aggregateId / aggregateType / expectedVersion を Awe から導出する', async () => {
    const captured: Captured[] = [];
    const awe = createCounter(CounterId.generate(), 5);
    const metadata = eventMetadata({ correlationId: 'corr-9' });

    await either((raise) => dispatchAwe(raise, capturingDispatcher(captured), awe, metadata));

    expect(captured).toEqual([
      {
        aggregateId: awe.aggregate.id,
        aggregateType: 'Counter',
        eventCount: 1,
        expectedVersion: 0,
        metadata,
      },
    ]);
  });

  it('連鎖したコマンドの全イベントを、連鎖前の version を期待値としてディスパッチする', async () => {
    const captured: Captured[] = [];
    const awe = andThen(createCounter(CounterId.generate(), 0), (counter) => increment(counter, 1));

    const result = await either((raise) => dispatchAwe(raise, capturingDispatcher(captured), awe));

    expect(result).toEqual({
      ok: true,
      value: { newVersion: 2, globalPosition: 0, storedEvents: [] },
    });
    expect(captured[0]?.eventCount).toBe(2);
    expect(captured[0]?.expectedVersion).toBe(0);
  });
});
