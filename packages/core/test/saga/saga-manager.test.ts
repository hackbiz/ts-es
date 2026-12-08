// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/saga/SagaManagerTest.kt
//
// タイムアウトのテストは、移植元の delay(200) の代わりにフェイクタイマーで時間を進める。
// close() と CoroutineScope の注入のテストは、外部の AbortSignal のテストに置き換えた
import { createInMemorySagaStore } from '@ts-es/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type InventoryReserved,
  type OrderPlaced,
  type OrderSagaState,
  orderSaga,
  orderSagaState,
  type PaymentCompleted,
  type PaymentFailed,
} from '../../../testing/fixtures/order-saga.ts';
import {
  createSagaManager,
  defineSaga,
  type Saga,
  type SagaCommand,
  type SagaCommandDispatcher,
  type SagaManagerConfig,
  type SagaStore,
  SagaTransition,
} from '../../src/index.ts';

const orderPlaced = (orderId = 'order-1'): OrderPlaced => ({
  type: 'OrderPlaced',
  orderId,
  customerId: 'customer-1',
  productId: 'product-1',
  quantity: 2,
  totalAmount: 1000,
});

const inventoryReserved = (orderId = 'order-1'): InventoryReserved => ({
  type: 'InventoryReserved',
  orderId,
  productId: 'product-1',
  quantity: 2,
});

const paymentCompleted = (paymentId: string): PaymentCompleted => ({
  type: 'PaymentCompleted',
  orderId: 'order-1',
  paymentId,
  amount: 1000,
});

const paymentFailed = (): PaymentFailed => ({
  type: 'PaymentFailed',
  orderId: 'order-1',
  reason: 'Insufficient funds',
});

const setup = () => {
  const sagaStore = createInMemorySagaStore();
  const dispatched: SagaCommand[] = [];
  const commandDispatcher: SagaCommandDispatcher = {
    dispatch: async (command) => {
      dispatched.push(command);
    },
  };
  const logs: string[] = [];

  const createManager = (
    options: {
      sagas?: readonly Saga[];
      config?: Partial<SagaManagerConfig>;
      store?: SagaStore;
      signal?: AbortSignal;
    } = {},
  ) =>
    createSagaManager({
      sagaStore: options.store ?? sagaStore,
      sagas: options.sagas ?? [orderSaga()],
      config: { timeoutCheckInterval: 100, commandDispatcher, ...options.config },
      logger: {
        warn: (message) => logs.push(`warn: ${message}`),
        error: (message) => logs.push(`error: ${message}`),
      },
      ...(options.signal !== undefined && { signal: options.signal }),
    });

  /** OrderSaga の状態を取得する */
  const loadOrder = async (sagaId = 'order-1') => sagaStore.load('OrderSaga', sagaId);

  return { sagaStore, dispatched, logs, createManager, loadOrder };
};

describe('createSagaManager', () => {
  describe('新しい Saga の開始', () => {
    it('shouldStart が true の場合に新しい Saga を開始する', async () => {
      const { createManager, loadOrder } = setup();

      await createManager().handle(orderPlaced());

      expect(await loadOrder()).toMatchObject({
        state: {
          orderId: 'order-1',
          customerId: 'customer-1',
          productId: 'product-1',
          quantity: 2,
          totalAmount: 1000,
          currentStep: 'reserving_inventory',
        },
        version: 2,
      });
    });
  });

  describe('開始イベントの再配信のガード', () => {
    it('開始イベントの再配信で進行中の Saga が初期状態に巻き戻らない', async () => {
      const { dispatched, createManager, loadOrder } = setup();
      const manager = createManager();
      await manager.handle(orderPlaced());
      // Saga を次のステップへ進める
      await manager.handle(inventoryReserved());
      expect((await loadOrder())?.state.currentStep).toBe('processing_payment');
      const commandCountBefore = dispatched.length;

      // at-least-once 配信による開始イベントの再配信
      await manager.handle(orderPlaced());

      expect((await loadOrder())?.state.currentStep).toBe('processing_payment');
      // 再配信でコマンドが重複して発行されない
      expect(dispatched).toHaveLength(commandCountBefore);
    });

    it('load と insert の間に他のインスタンスが開始していたら何もしない', async () => {
      const { sagaStore, dispatched, createManager, loadOrder } = setup();
      // load は空を返すが insert は重複で失敗する(他のインスタンスが先に開始した)
      const racingStore: SagaStore = {
        ...sagaStore,
        load: async () => undefined,
        insert: async (sagaType, state) => {
          await sagaStore.insert(sagaType, state);
          return false;
        },
      };

      await createManager({ store: racingStore }).handle(orderPlaced());

      expect(await loadOrder()).toMatchObject({
        state: { currentStep: 'order_placed' },
        version: 1,
      });
      expect(dispatched).toEqual([]);
    });
  });

  describe('既存の Saga の継続', () => {
    it('extractSagaId で既存の Saga を継続する', async () => {
      const { createManager, loadOrder } = setup();
      const manager = createManager();
      await manager.handle(orderPlaced());

      await manager.handle(inventoryReserved());

      expect((await loadOrder())?.state.currentStep).toBe('processing_payment');
    });

    it('並行遷移に負けた遷移は破棄して警告を出す', async () => {
      const { sagaStore, dispatched, logs, createManager, loadOrder } = setup();
      await createManager().handle(orderPlaced());
      dispatched.length = 0;
      // load した後に他のインスタンスが遷移させた(update がバージョン不一致で失敗する)
      const racingStore: SagaStore = { ...sagaStore, update: async () => false };

      await createManager({ store: racingStore }).handle(inventoryReserved());

      expect((await loadOrder())?.state.currentStep).toBe('reserving_inventory');
      expect(dispatched).toEqual([]);
      expect(logs).toEqual([
        'warn: Saga OrderSaga (order-1) transition discarded due to concurrent modification (expected version 2)',
      ]);
    });
  });

  describe('対象外のイベント', () => {
    it('該当する Saga が無いイベントは無視する', async () => {
      const { createManager, loadOrder } = setup();

      await createManager().handle(inventoryReserved('unknown-order'));

      expect(await loadOrder('unknown-order')).toBeUndefined();
    });

    it('処理しないイベントタイプは無視する', async () => {
      const { dispatched, createManager } = setup();

      await createManager().handle({ type: 'UnknownEvent' });

      expect(dispatched).toEqual([]);
    });

    it('extractSagaId が undefined のイベントは無視する', async () => {
      const { sagaStore, createManager } = setup();
      const saga = defineSaga<OrderSagaState, InventoryReserved>({
        sagaType: 'OrderSaga',
        handledEventTypes: ['InventoryReserved'],
        shouldStart: () => false,
        extractSagaId: () => undefined,
        createInitialState: () => orderSagaState({ sagaId: 'unused' }),
        handle: (state) => SagaTransition.complete(state),
      });
      await sagaStore.insert('OrderSaga', orderSagaState({ sagaId: 'order-1' }));

      await createManager({ sagas: [saga] }).handle(inventoryReserved());

      expect(await sagaStore.load('OrderSaga', 'order-1')).toMatchObject({ version: 1 });
    });
  });

  describe('コマンドのディスパッチ', () => {
    it('Proceed のときにコマンドをディスパッチする', async () => {
      const { dispatched, createManager } = setup();

      await createManager().handle(orderPlaced());

      expect(dispatched).toMatchObject([
        {
          type: 'ReserveInventoryCommand',
          orderId: 'order-1',
          productId: 'product-1',
          quantity: 2,
        },
      ]);
    });

    it('次のステップのコマンドを順にディスパッチする', async () => {
      const { dispatched, createManager } = setup();
      const manager = createManager();
      await manager.handle(orderPlaced());
      dispatched.length = 0;

      await manager.handle(inventoryReserved());

      expect(dispatched.map((command) => command.type)).toEqual(['ProcessPaymentCommand']);
    });

    it('Compensate のときに補償コマンドをディスパッチする', async () => {
      const { dispatched, createManager } = setup();
      const manager = createManager();
      await manager.handle(orderPlaced());
      await manager.handle(inventoryReserved());
      dispatched.length = 0;

      // 決済失敗 → 補償処理
      await manager.handle(paymentFailed());

      expect(dispatched.map((command) => command.type)).toEqual([
        'ReleaseInventoryCommand',
        'CancelOrderCommand',
      ]);
    });

    it('ディスパッチの失敗はログに出し、遷移は保存したまま残りのコマンドを続ける(at-most-once)', async () => {
      const { logs, createManager, loadOrder } = setup();
      const dispatched: string[] = [];
      const manager = createManager({
        config: {
          commandDispatcher: {
            dispatch: async (command) => {
              if (command.type === 'ReleaseInventoryCommand') throw new Error('broker down');
              dispatched.push(command.type);
            },
          },
        },
      });
      await manager.handle(orderPlaced());
      await manager.handle(inventoryReserved());

      await manager.handle(paymentFailed());

      expect((await loadOrder())?.state.status).toBe('COMPENSATING');
      expect(dispatched).toEqual([
        'ReserveInventoryCommand',
        'ProcessPaymentCommand',
        'CancelOrderCommand',
      ]);
      expect(logs).toEqual([
        'error: Failed to dispatch saga command (configure commandDelivery for at-least-once): broker down',
      ]);
    });

    it('ディスパッチャーが無い場合はコマンドをディスパッチしない', async () => {
      const { dispatched, createManager, loadOrder } = setup();

      await createManager({ config: { commandDispatcher: undefined } }).handle(orderPlaced());

      expect(dispatched).toEqual([]);
      expect(await loadOrder()).toBeDefined();
    });
  });

  describe('Saga の完了', () => {
    it('Complete で正常終了する', async () => {
      const { createManager, loadOrder } = setup();
      const manager = createManager();
      await manager.handle(orderPlaced());
      await manager.handle(inventoryReserved());

      await manager.handle(paymentCompleted('payment-123'));

      expect(await loadOrder()).toMatchObject({
        state: { status: 'COMPLETED', paymentId: 'payment-123' },
      });
    });

    it('完了済みの Saga へのイベントは無視する', async () => {
      const { dispatched, createManager, loadOrder } = setup();
      const manager = createManager();
      await manager.handle(orderPlaced());
      await manager.handle(inventoryReserved());
      await manager.handle(paymentCompleted('payment-123'));
      dispatched.length = 0;

      // 完了後に再びイベントを送る
      await manager.handle(paymentCompleted('payment-456'));

      expect(dispatched).toEqual([]);
      expect((await loadOrder())?.state).toMatchObject({ paymentId: 'payment-123' });
    });
  });

  describe('タイムアウト', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('timeoutCheckInterval ごとにタイムアウトした Saga を処理する', async () => {
      const { createManager, loadOrder } = setup();
      const manager = createManager({
        sagas: [orderSaga(50)],
        config: { timeoutCheckInterval: 10 },
      });
      await manager.handle(orderPlaced());

      manager.startTimeoutProcessing();
      await vi.advanceTimersByTimeAsync(50);
      expect((await loadOrder())?.state.status).toBe('IN_PROGRESS');

      await vi.advanceTimersByTimeAsync(10);
      await manager.stopTimeoutProcessing();

      expect((await loadOrder())?.state).toMatchObject({
        status: 'TIMED_OUT',
        currentStep: 'timed_out',
      });
    });

    it('onTimeout の既定は TIMEOUT エラーで Saga を失敗させる', async () => {
      const { sagaStore, logs, createManager } = setup();
      const saga = defineSaga<OrderSagaState, OrderPlaced>({
        sagaType: 'OrderSaga',
        handledEventTypes: [],
        shouldStart: () => false,
        extractSagaId: (event) => event.orderId,
        createInitialState: () => orderSagaState({ sagaId: 'unused' }),
        handle: (state) => SagaTransition.ignore(state),
      });
      await sagaStore.insert(
        'OrderSaga',
        orderSagaState({
          sagaId: 'order-1',
          status: 'IN_PROGRESS',
          timeoutAt: new Date(Date.now() - 1),
        }),
      );

      expect(saga.onTimeout(orderSagaState({ sagaId: 'order-1' }))).toMatchObject({
        type: 'Fail',
        error: { code: 'TIMEOUT', message: 'Saga timed out', details: {} },
      });

      const manager = createManager({ sagas: [saga] });
      manager.startTimeoutProcessing();
      await vi.advanceTimersByTimeAsync(100);
      await manager.stopTimeoutProcessing();

      expect(await sagaStore.load('OrderSaga', 'order-1')).toMatchObject({ version: 2 });
      expect(logs).toEqual(['error: Saga OrderSaga failed: TIMEOUT - Saga timed out']);
    });

    it('タイムアウト処理の失敗はログに出して続ける', async () => {
      const { sagaStore, logs, createManager } = setup();
      let calls = 0;
      const manager = createManager({
        store: {
          ...sagaStore,
          findTimedOut: async (sagaType) => {
            calls++;
            if (calls === 1) throw new Error('connection lost');
            return sagaStore.findTimedOut(sagaType);
          },
        },
      });

      manager.startTimeoutProcessing();
      await vi.advanceTimersByTimeAsync(200);
      await manager.stopTimeoutProcessing();

      expect(calls).toBe(2);
      expect(logs).toEqual([
        'error: Error processing timeouts for saga OrderSaga: connection lost',
      ]);
    });

    it('二重に開始すると警告を出して無視する', async () => {
      const { logs, createManager } = setup();
      const manager = createManager();

      manager.startTimeoutProcessing();
      manager.startTimeoutProcessing();
      await manager.stopTimeoutProcessing();

      expect(logs).toEqual(['warn: Saga timeout processing is already running']);
    });

    it('外部の signal を abort すると停止し、stop は外部の signal を abort しない', async () => {
      const controller = new AbortController();
      const { sagaStore, createManager } = setup();
      let checks = 0;
      const manager = createManager({
        store: {
          ...sagaStore,
          findTimedOut: async (sagaType) => {
            checks++;
            return sagaStore.findTimedOut(sagaType);
          },
        },
        signal: controller.signal,
      });

      manager.startTimeoutProcessing();
      await manager.stopTimeoutProcessing();
      expect(controller.signal.aborted).toBe(false);

      manager.startTimeoutProcessing();
      controller.abort();
      await manager.stopTimeoutProcessing();
      // abort 済みの signal では再開しない
      manager.startTimeoutProcessing();
      await vi.advanceTimersByTimeAsync(1000);

      expect(checks).toBe(0);
    });
  });

  describe('複数の Saga', () => {
    it('同じイベントで複数の Saga を開始できる', async () => {
      const { sagaStore, createManager } = setup();
      const auditSaga = defineSaga<OrderSagaState, OrderPlaced>({
        sagaType: 'AuditSaga',
        handledEventTypes: ['OrderPlaced'],
        shouldStart: (event) => event.type === 'OrderPlaced',
        extractSagaId: (event) => `audit-${event.orderId}`,
        createInitialState: (event) =>
          orderSagaState({ sagaId: `audit-${event.orderId}`, orderId: event.orderId }),
        handle: (state) => SagaTransition.complete({ ...state, status: 'COMPLETED' }),
      });

      await createManager({ sagas: [orderSaga(), auditSaga] }).handle(orderPlaced());

      // 両方の Saga が開始されている
      expect(await sagaStore.load('OrderSaga', 'order-1')).toBeDefined();
      expect(await sagaStore.load('AuditSaga', 'audit-order-1')).toMatchObject({
        state: { status: 'COMPLETED' },
      });
    });

    it('ある Saga の失敗はログに出し、他の Saga の処理を続ける', async () => {
      const { sagaStore, logs, createManager } = setup();
      const failingSaga = defineSaga<OrderSagaState, OrderPlaced>({
        sagaType: 'FailingSaga',
        handledEventTypes: ['OrderPlaced'],
        shouldStart: () => true,
        extractSagaId: (event) => event.orderId,
        createInitialState: () => {
          throw new Error('boom');
        },
        handle: (state) => SagaTransition.ignore(state),
      });

      await createManager({ sagas: [failingSaga, orderSaga()] }).handle(orderPlaced());

      expect(await sagaStore.load('OrderSaga', 'order-1')).toBeDefined();
      expect(logs).toEqual(['error: Error handling event OrderPlaced for saga FailingSaga: boom']);
    });
  });
});
