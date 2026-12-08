import { describe, expectTypeOf, it } from 'vitest';
import { CounterId } from '../../../testing/fixtures/counter.ts';
import {
  type AggregateId,
  defineAggregateId,
  either,
  type InvalidAggregateIdFormat,
  type Raise,
  type Result,
} from '../../src/index.ts';

const OrderId = defineAggregateId('OrderId');
type OrderId = AggregateId<'OrderId'>;

describe('defineAggregateId', () => {
  it('集約ごとに区別されるブランド付きの文字列を返す', () => {
    expectTypeOf(CounterId.generate()).toEqualTypeOf<CounterId>();
    expectTypeOf(OrderId.unsafeFrom('x')).toEqualTypeOf<OrderId>();
    expectTypeOf<CounterId>().toExtend<string>();
    expectTypeOf<CounterId>().toExtend<AggregateId>();
    expectTypeOf<OrderId>().not.toExtend<CounterId>();
    expectTypeOf<string>().not.toExtend<CounterId>();
  });

  it('create は InvalidAggregateIdFormat を raise する', () => {
    const result = either((raise: Raise<InvalidAggregateIdFormat>) => CounterId.create(raise, 'x'));
    expectTypeOf(result).toEqualTypeOf<Result<InvalidAggregateIdFormat, CounterId>>();

    // @ts-expect-error 別のエラー型の Raise は渡せない
    either((raise: Raise<{ readonly type: 'Other' }>) => CounterId.create(raise, 'x'));
  });
});
