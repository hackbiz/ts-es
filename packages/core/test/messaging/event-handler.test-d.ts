import { describe, expectTypeOf, it } from 'vitest';
import type { CounterEvent, CounterIncremented } from '../../../testing/fixtures/counter.ts';
import { type EventEnvelope, type EventHandler, eventHandler } from '../../src/index.ts';

describe('eventHandler', () => {
  it('on / onEvent は type からイベントの型を絞り込む', () => {
    const handler = eventHandler<CounterEvent>(({ on, onEvent }) => {
      on('CounterIncremented', (_raise, event, envelope) => {
        expectTypeOf(event).toEqualTypeOf<CounterIncremented>();
        expectTypeOf(envelope).toEqualTypeOf<EventEnvelope<CounterIncremented>>();
      });
      onEvent('CounterDecremented', (_raise, event) => {
        expectTypeOf(event.amount).toEqualTypeOf<number>();
      });
    });

    expectTypeOf(handler).toEqualTypeOf<EventHandler<CounterEvent>>();
  });

  it('イベント型に含まれない type は登録できない', () => {
    eventHandler<CounterEvent>(({ onEvent }) => {
      // @ts-expect-error CounterEvent に 'CounterReset' はない
      onEvent('CounterReset', () => {});
    });
  });
});
