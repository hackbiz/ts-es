import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  CounterCreated,
  type CounterEvent,
  type CounterId,
  counterEventSerializer,
} from '../../../testing/fixtures/counter.ts';
import {
  createEventSerializer,
  type DomainEvent,
  defineEvent,
  type EventOf,
  type EventSerializer,
} from '../../src/index.ts';

describe('defineEvent / EventOf', () => {
  it('type リテラルとスキーマの出力型からイベント型を推論する', () => {
    expectTypeOf<CounterCreated>().toEqualTypeOf<{
      readonly type: 'CounterCreated';
      readonly counterId: CounterId;
      readonly initialValue: number;
    }>();
    expectTypeOf<CounterCreated>().toExtend<DomainEvent>();
  });

  it('定義の共用体からイベントの共用体を推論する', () => {
    const A = defineEvent({ type: 'A', schema: z.object({ a: z.number() }) });
    const B = defineEvent({ type: 'B', schema: z.object({ b: z.string().optional() }) });

    expectTypeOf<EventOf<typeof A | typeof B>>().toEqualTypeOf<
      | { readonly type: 'A'; readonly a: number }
      | { readonly type: 'B'; readonly b?: string | undefined }
    >();
  });

  it('スキーマの出力に type を含めることはできない', () => {
    defineEvent({
      type: 'A',
      // @ts-expect-error type は defineEvent の type で決まる
      schema: z.object({ type: z.string() }),
    });
  });

  it('defaults はスキーマの入力のフィールドに限られる', () => {
    defineEvent({
      type: 'A',
      schema: z.object({ plan: z.string() }),
      defaults: { plan: 'FREE' },
    });
    defineEvent({
      type: 'A',
      schema: z.object({ plan: z.string() }),
      // @ts-expect-error 入力の型と一致しない
      defaults: { plan: 1 },
    });
  });
});

describe('createEventSerializer', () => {
  it('登録したイベントの共用体を扱うシリアライザを返す', () => {
    expectTypeOf(counterEventSerializer).toEqualTypeOf<EventSerializer<CounterEvent>>();
    expectTypeOf(counterEventSerializer.deserialize).returns.toEqualTypeOf<CounterEvent>();
  });

  it('任意のイベントを扱う EventSerializer として渡せる', () => {
    expectTypeOf(counterEventSerializer).toExtend<EventSerializer>();
  });

  it('登録していないイベントは serialize できない', () => {
    const serializer = createEventSerializer([CounterCreated]);
    // @ts-expect-error CounterIncremented は登録していない
    serializer.serialize({ type: 'CounterIncremented', counterId: 'x', amount: 1 });
  });
});
