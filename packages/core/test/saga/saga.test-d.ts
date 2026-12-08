// Saga の型の検証(移植元の SagaTransitionTest の SagaStatus の列挙のテストを含む)
import { describe, expectTypeOf, it } from 'vitest';
import {
  type OrderSagaEvent,
  type OrderSagaState,
  orderSaga,
} from '../../../testing/fixtures/order-saga.ts';
import { defineSaga, type Saga, type SagaStatus, SagaTransition } from '../../src/index.ts';

describe('SagaStatus', () => {
  it('すべてのステータス値が定義されている', () => {
    expectTypeOf<SagaStatus>().toEqualTypeOf<
      'STARTED' | 'IN_PROGRESS' | 'COMPENSATING' | 'COMPLETED' | 'FAILED' | 'TIMED_OUT'
    >();
  });
});

describe('defineSaga', () => {
  it('handledEventTypes にはイベントの type だけを書ける', () => {
    defineSaga<OrderSagaState, OrderSagaEvent>({
      sagaType: 'OrderSaga',
      // @ts-expect-error 'UnknownEvent' は OrderSagaEvent の type ではない
      handledEventTypes: ['UnknownEvent'],
      shouldStart: () => true,
      extractSagaId: (event) => event.orderId,
      createInitialState: () => {
        throw new Error('unused');
      },
      handle: (state) => SagaTransition.ignore(state),
    });
  });

  it('handle はイベントの型を type で絞り込める', () => {
    defineSaga<OrderSagaState, OrderSagaEvent>({
      sagaType: 'OrderSaga',
      handledEventTypes: ['PaymentCompleted'],
      shouldStart: () => false,
      extractSagaId: (event) => event.orderId,
      createInitialState: () => {
        throw new Error('unused');
      },
      handle: (state, event) => {
        if (event.type === 'PaymentCompleted') {
          expectTypeOf(event.paymentId).toEqualTypeOf<string>();
        }
        return SagaTransition.ignore(state);
      },
    });
  });

  it('状態とイベントの型が異なる Saga を、型引数を省略した Saga として扱える', () => {
    expectTypeOf(orderSaga()).toExtend<Saga>();
  });
});
