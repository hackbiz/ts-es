import type { DomainError, Raise } from '@ts-es/core';
import { describe, expectTypeOf, it } from 'vitest';
import {
  Counter,
  type CounterCreated,
  type CounterDecremented,
  type CounterEvent,
  CounterId,
  increment,
} from '../fixtures/counter.ts';
import { aggregateFixture } from '../src/index.ts';

const id = CounterId.generate();
const fixture = aggregateFixture(Counter.reconstitute);
const created: CounterCreated = { type: 'CounterCreated', counterId: id, initialValue: 0 };

describe('aggregateFixture', () => {
  it('given のイベントは集約のイベント型に限られる', () => {
    // @ts-expect-error 集約のイベントではない
    fixture.given({ type: 'Unknown' });
  });

  it('whenCommand は Raise<DomainError> と集約を受け取り、同じ集約の Awe を返す', () => {
    fixture.given(created).whenCommand((raise, counter) => {
      expectTypeOf(raise).toEqualTypeOf<Raise<DomainError>>();
      expectTypeOf(counter).toEqualTypeOf<Counter>();
      return increment(counter);
    });
    // @ts-expect-error Awe ではない値は返せない
    fixture.given(created).whenCommand((_raise, counter) => counter);
  });

  it('single と event はイベントの type から型を絞る', () => {
    fixture
      .given(created)
      .whenCommand((_raise, counter) => increment(counter))
      .thenEvents(({ single, event, events }) => {
        expectTypeOf(events).toEqualTypeOf<readonly CounterEvent[]>();
        single('CounterCreated', (e) => expectTypeOf(e).toEqualTypeOf<CounterCreated>());
        event(0, 'CounterDecremented', (e) => expectTypeOf(e).toEqualTypeOf<CounterDecremented>());
        // @ts-expect-error 集約のイベントの type ではない
        single('Unknown');
      });
  });

  it('thenError は型引数のエラー型に絞り、type の文字列と一致しないとエラーになる', () => {
    type CounterTooLarge = { readonly type: 'CounterTooLarge'; readonly value: number };
    const when = fixture.given(created).whenCommand((_raise, counter) => increment(counter));

    when.thenError<CounterTooLarge>('CounterTooLarge', (error) => {
      expectTypeOf(error).toEqualTypeOf<CounterTooLarge>();
    });
    // @ts-expect-error 型引数の type と一致しない
    when.thenError<CounterTooLarge>('CounterNotFound');
  });
});
