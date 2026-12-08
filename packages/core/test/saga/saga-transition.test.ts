// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/saga/SagaTransitionTest.kt
// (SagaStatus の列挙のテストは saga.test-d.ts の型テストに移した)
import { describe, expect, it } from 'vitest';
import {
  cancelOrderCommand,
  orderSagaState,
  processPaymentCommand,
  releaseInventoryCommand,
  reserveInventoryCommand,
} from '../../../testing/fixtures/order-saga.ts';
import { CommandId, SagaTransition, sagaError } from '../../src/index.ts';

describe('SagaTransition', () => {
  describe('proceed', () => {
    it('新しい状態とコマンドを保持する', () => {
      const state = orderSagaState({
        sagaId: 'order-1',
        status: 'IN_PROGRESS',
        currentStep: 'processing_payment',
        orderId: 'order-1',
        customerId: 'customer-1',
        productId: 'product-1',
        quantity: 2,
        totalAmount: 1000,
      });
      const commands = [
        processPaymentCommand({ orderId: 'order-1', customerId: 'customer-1', amount: 1000 }),
      ];

      const transition = SagaTransition.proceed(state, commands);

      expect(transition).toEqual({ type: 'Proceed', newState: state, commands });
      expect(transition.commands[0]).toMatchObject({ type: 'ProcessPaymentCommand', amount: 1000 });
    });

    it('コマンドなしでも作成できる', () => {
      const state = orderSagaState({ sagaId: 'order-1', currentStep: 'waiting' });

      const transition = SagaTransition.proceed(state);

      expect(transition.newState).toBe(state);
      expect(transition.commands).toEqual([]);
    });
  });

  describe('compensate', () => {
    it('新しい状態と補償コマンドを保持する', () => {
      const state = orderSagaState({
        sagaId: 'order-1',
        status: 'COMPENSATING',
        currentStep: 'compensating',
        orderId: 'order-1',
        productId: 'product-1',
        quantity: 2,
      });
      const compensations = [
        releaseInventoryCommand({ orderId: 'order-1', productId: 'product-1', quantity: 2 }),
        cancelOrderCommand({ orderId: 'order-1', reason: 'Payment failed' }),
      ];

      const transition = SagaTransition.compensate(state, compensations);

      expect(transition).toEqual({ type: 'Compensate', newState: state, compensations });
      expect(transition.compensations.map((command) => command.type)).toEqual([
        'ReleaseInventoryCommand',
        'CancelOrderCommand',
      ]);
    });

    it('補償コマンドなしでも作成できる', () => {
      const state = orderSagaState({
        sagaId: 'order-1',
        status: 'COMPENSATING',
        currentStep: 'compensating',
      });

      const transition = SagaTransition.compensate(state);

      expect(transition.newState).toBe(state);
      expect(transition.compensations).toEqual([]);
    });
  });

  describe('complete', () => {
    it('最終状態を保持する', () => {
      const state = orderSagaState({
        sagaId: 'order-1',
        status: 'COMPLETED',
        currentStep: 'completed',
        orderId: 'order-1',
        paymentId: 'payment-123',
      });

      const transition = SagaTransition.complete(state);

      expect(transition).toEqual({ type: 'Complete', finalState: state });
      expect(transition.finalState.paymentId).toBe('payment-123');
    });
  });

  describe('fail', () => {
    it('状態とエラーを保持する', () => {
      const state = orderSagaState({
        sagaId: 'order-1',
        status: 'FAILED',
        currentStep: 'failed',
        failureReason: 'Insufficient funds',
      });
      const error = sagaError('PAYMENT_FAILED', 'Insufficient funds', {
        balance: 500,
        required: 1000,
      });

      const transition = SagaTransition.fail(state, error);

      expect(transition).toEqual({
        type: 'Fail',
        state,
        error: {
          code: 'PAYMENT_FAILED',
          message: 'Insufficient funds',
          details: { balance: 500, required: 1000 },
        },
      });
    });
  });

  describe('ignore', () => {
    it('状態のみを保持する', () => {
      const state = orderSagaState({ sagaId: 'order-1', status: 'IN_PROGRESS' });

      expect(SagaTransition.ignore(state)).toEqual({ type: 'Ignore', state });
    });
  });
});

describe('sagaError', () => {
  it('コード、メッセージ、詳細を保持する', () => {
    expect(sagaError('TIMEOUT', 'Saga timed out', { step: 'payment', elapsed: 300 })).toEqual({
      code: 'TIMEOUT',
      message: 'Saga timed out',
      details: { step: 'payment', elapsed: 300 },
    });
  });

  it('詳細は既定で空', () => {
    expect(sagaError('ERROR', 'Something went wrong').details).toEqual({});
  });
});

describe('SagaCommand', () => {
  it('コマンドIDを持つ', () => {
    const command = reserveInventoryCommand({
      orderId: 'order-1',
      productId: 'product-1',
      quantity: 5,
    });

    expect(command.commandId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('カスタムのコマンドIDを指定できる', () => {
    const customId = CommandId.generate();

    const command = processPaymentCommand({
      commandId: customId,
      orderId: 'order-1',
      customerId: 'customer-1',
      amount: 1000,
    });

    expect(command.commandId).toBe(customId);
  });
});
