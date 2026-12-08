// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/saga/SagaCommandDeliveryTest.kt
// (SagaCommandWorker のテストは移植元に無いため、P5 の SnapshotWorker と同じ観点で追加した)
import { createInMemorySagaCommandStore, createInMemorySagaStore } from '@ts-es/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type InventoryReserved,
  type OrderPlaced,
  orderSaga,
  orderSagaCommandSerializer,
  reserveInventoryCommand,
} from '../../../testing/fixtures/order-saga.ts';
import {
  createSagaCommandDelivery,
  createSagaCommandWorker,
  createSagaManager,
  type SagaCommand,
  type SagaCommandStore,
} from '../../src/index.ts';

const setup = (commandStore: SagaCommandStore = createInMemorySagaCommandStore()) => {
  const dispatched: SagaCommand[] = [];
  const logs: string[] = [];
  const failure = { dispatch: false };
  const logger = {
    warn: (message: string) => logs.push(`warn: ${message}`),
    error: (message: string) => logs.push(`error: ${message}`),
  };
  const dispatcher = {
    dispatch: async (command: SagaCommand) => {
      if (failure.dispatch) throw new Error('injected dispatch failure');
      dispatched.push(command);
    },
  };
  const delivery = createSagaCommandDelivery({
    commandStore,
    serializer: orderSagaCommandSerializer,
    dispatcher,
    maxRetryCount: 2,
    logger,
  });
  return { dispatched, logs, failure, dispatcher, delivery, logger };
};

const reserveCommand = (orderId = 'order-1') =>
  reserveInventoryCommand({ orderId, productId: 'product-1', quantity: 2 });

const inventoryReserved: InventoryReserved = {
  type: 'InventoryReserved',
  orderId: 'order-1',
  productId: 'product-1',
  quantity: 2,
};

const orderPlaced: OrderPlaced = {
  type: 'OrderPlaced',
  orderId: 'order-1',
  customerId: 'customer-1',
  productId: 'product-1',
  quantity: 2,
  totalAmount: 1000,
};

describe('createSagaCommandDelivery', () => {
  it('toPending は Saga とコマンドの情報を持つ PENDING のコマンドを作る', () => {
    const { delivery } = setup();
    const command = reserveCommand();

    const [pending] = delivery.toPending('OrderSaga', 'order-1', [command]);

    expect(pending).toMatchObject({
      sagaType: 'OrderSaga',
      sagaId: 'order-1',
      commandType: 'ReserveInventoryCommand',
      commandId: command.commandId,
      status: 'PENDING',
      retryCount: 0,
    });
    expect(
      orderSagaCommandSerializer.deserialize(
        pending?.payload ?? new Uint8Array(),
        'ReserveInventoryCommand',
      ),
    ).toEqual(command);
  });

  it('即時ディスパッチの失敗後、processOnce が回収して再配送する', async () => {
    const commandStore = createInMemorySagaCommandStore();
    const { dispatched, failure, delivery, logs } = setup(commandStore);
    const command = reserveCommand();
    const pending = delivery.toPending('OrderSaga', 'order-1', [command]);
    await commandStore.saveAll(pending);

    failure.dispatch = true;
    await delivery.dispatchImmediately(pending, [command]);
    expect(dispatched).toEqual([]);
    expect(await commandStore.findPending()).toHaveLength(1);
    expect(logs).toEqual([
      `error: Failed to dispatch saga command (will retry): ${pending[0]?.id} (ReserveInventoryCommand) - injected dispatch failure`,
    ]);

    // 障害の回復後、ワーカーのポーリングが回収する
    failure.dispatch = false;
    expect(await delivery.processOnce()).toBe(1);
    expect(dispatched).toEqual([command]);
    expect(await commandStore.findPending()).toEqual([]);
  });

  it('状態の保存直後のクラッシュ(即時ディスパッチ未実行)でもコマンドが失われない', async () => {
    const commandStore = createInMemorySagaCommandStore();
    const { dispatched, delivery } = setup(commandStore);
    // 永続化だけ行ってプロセスが落ちたと仮定する(dispatchImmediately を呼ばない)
    await commandStore.saveAll(delivery.toPending('OrderSaga', 'order-1', [reserveCommand()]));

    // 別プロセスに当たるワーカーが回収する
    expect(await delivery.processOnce()).toBe(1);
    expect(dispatched).toHaveLength(1);
  });

  it('再配送されるコマンドは永続化時の commandId を保持する', async () => {
    const commandStore = createInMemorySagaCommandStore();
    const { dispatched, delivery } = setup(commandStore);
    const command = reserveCommand();
    const pending = delivery.toPending('OrderSaga', 'order-1', [command]);
    expect(pending[0]?.commandId).toBe(command.commandId);
    await commandStore.saveAll(pending);

    await delivery.processOnce();

    expect(dispatched[0]?.commandId).toBe(command.commandId);
  });

  it('リトライ上限を超えると DEAD に遷移し、自動の再配送が止まる', async () => {
    const commandStore = createInMemorySagaCommandStore();
    const { dispatched, failure, delivery, logs } = setup(commandStore);
    await commandStore.saveAll(delivery.toPending('OrderSaga', 'order-1', [reserveCommand()]));

    failure.dispatch = true;
    // 3回目の失敗で retryCount=3 > 2 → DEAD
    for (let i = 0; i < 3; i++) expect(await delivery.processOnce()).toBe(0);

    expect(await commandStore.findPending()).toEqual([]);
    expect(commandStore.all()).toMatchObject([{ status: 'DEAD', retryCount: 3 }]);
    expect(logs.at(-1)).toBe(
      `warn: Saga command moved to DEAD after 3 retries: ${commandStore.all()[0]?.id} (ReserveInventoryCommand for saga OrderSaga/order-1) - injected dispatch failure`,
    );

    failure.dispatch = false;
    expect(await delivery.processOnce()).toBe(0); // DEAD は再配送しない
    expect(dispatched).toEqual([]);
  });

  it('processOnce は limit 件まで回収する', async () => {
    const commandStore = createInMemorySagaCommandStore();
    const { delivery } = setup(commandStore);
    await commandStore.saveAll(
      delivery.toPending('OrderSaga', 'order-1', [
        reserveCommand(),
        reserveCommand(),
        reserveCommand(),
      ]),
    );

    expect(await delivery.processOnce(2)).toBe(2);
    expect(await commandStore.findPending()).toHaveLength(1);
  });

  describe('SagaManager との統合', () => {
    it('遷移のコマンドを永続化して即時ディスパッチする', async () => {
      const commandStore = createInMemorySagaCommandStore();
      const { dispatched, dispatcher, delivery } = setup(commandStore);
      const sagaStore = createInMemorySagaStore();
      const manager = createSagaManager({
        sagaStore,
        sagas: [orderSaga()],
        config: { commandDispatcher: dispatcher, commandDelivery: delivery },
      });

      await manager.handle(orderPlaced);

      // 状態遷移が保存され、コマンドが配送されている
      expect(await sagaStore.load('OrderSaga', 'order-1')).toBeDefined();
      expect(dispatched).toHaveLength(1);
      // コマンドは永続化済み(PROCESSED)
      expect(commandStore.all()).toMatchObject([{ status: 'PROCESSED' }]);
    });

    it('ディスパッチに失敗しても遷移は保存され、コマンドは PENDING に残って後で回収できる', async () => {
      const commandStore = createInMemorySagaCommandStore();
      const { dispatched, failure, dispatcher, delivery, logger } = setup(commandStore);
      const sagaStore = createInMemorySagaStore();
      const manager = createSagaManager({
        sagaStore,
        sagas: [orderSaga()],
        config: { commandDispatcher: dispatcher, commandDelivery: delivery },
        logger,
      });
      failure.dispatch = true;

      await manager.handle(orderPlaced);

      expect((await sagaStore.load('OrderSaga', 'order-1'))?.state.currentStep).toBe(
        'reserving_inventory',
      );
      expect(dispatched).toEqual([]);
      expect(await commandStore.findPending()).toHaveLength(1);

      failure.dispatch = false;
      expect(await delivery.processOnce()).toBe(1);
      expect(dispatched).toHaveLength(1);
    });

    it('状態の更新が楽観ロックで拒否されたら、コマンドを永続化もディスパッチもしない', async () => {
      const commandStore = createInMemorySagaCommandStore();
      const { dispatched, dispatcher, delivery, logger } = setup(commandStore);
      const sagaStore = createInMemorySagaStore();
      const config = { commandDispatcher: dispatcher, commandDelivery: delivery };
      await createSagaManager({ sagaStore, sagas: [orderSaga()], config, logger }).handle(
        orderPlaced,
      );
      dispatched.length = 0;
      const savedCommands = commandStore.all().length;
      // load した後に他のインスタンスが遷移させた(古いバージョンを返す)
      const racing = createSagaManager({
        sagaStore: {
          ...sagaStore,
          load: async (sagaType, sagaId) => {
            const envelope = await sagaStore.load(sagaType, sagaId);
            return envelope && { ...envelope, version: envelope.version - 1 };
          },
        },
        sagas: [orderSaga()],
        config,
        logger,
      });

      await racing.handle(inventoryReserved);

      expect(commandStore.all()).toHaveLength(savedCommands);
      expect(dispatched).toEqual([]);
    });
  });
});

describe('createSagaCommandWorker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pollingInterval ごとに配送待ちのコマンドを batchSize 件ずつ回収する', async () => {
    const commandStore = createInMemorySagaCommandStore();
    const { dispatched, delivery, logger } = setup(commandStore);
    const worker = createSagaCommandWorker({
      delivery,
      config: { pollingInterval: 500, batchSize: 1 },
      logger,
    });
    await commandStore.saveAll(
      delivery.toPending('OrderSaga', 'order-1', [reserveCommand(), reserveCommand()]),
    );

    worker.start();
    expect(worker.isRunning).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatched).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(dispatched).toHaveLength(2);

    await worker.stop();
    expect(worker.isRunning).toBe(false);
  });

  it('processOnce は batchSize 件まで回収する', async () => {
    const commandStore = createInMemorySagaCommandStore();
    const { delivery } = setup(commandStore);
    await commandStore.saveAll(
      delivery.toPending('OrderSaga', 'order-1', [reserveCommand(), reserveCommand()]),
    );

    expect(
      await createSagaCommandWorker({ delivery, config: { batchSize: 1 } }).processOnce(),
    ).toBe(1);
  });

  it('ポーリングで例外が起きてもログを出して続行し、二重の start は警告する', async () => {
    const commandStore = createInMemorySagaCommandStore();
    let calls = 0;
    const { delivery, logs, logger } = setup({
      ...commandStore,
      findPending: async (limit) => {
        calls++;
        if (calls === 1) throw new Error('connection lost');
        return commandStore.findPending(limit);
      },
    });
    const worker = createSagaCommandWorker({ delivery, config: { pollingInterval: 100 }, logger });

    worker.start();
    worker.start();
    await vi.advanceTimersByTimeAsync(100);
    await worker.stop();

    expect(calls).toBe(2);
    expect(logs).toEqual([
      'warn: SagaCommandWorker is already running',
      'error: Error in saga command worker polling: connection lost',
    ]);
  });

  it('外部の signal を abort すると停止し、stop は外部の signal を abort しない', async () => {
    const controller = new AbortController();
    const commandStore = createInMemorySagaCommandStore();
    const { dispatched, delivery } = setup(commandStore);
    const worker = createSagaCommandWorker({ delivery, signal: controller.signal });

    worker.start();
    await worker.stop();
    expect(controller.signal.aborted).toBe(false);

    worker.start();
    controller.abort();
    expect(worker.isRunning).toBe(false);
    await worker.stop();

    worker.start();
    await commandStore.saveAll(delivery.toPending('OrderSaga', 'order-1', [reserveCommand()]));
    await vi.advanceTimersByTimeAsync(1000);
    expect(dispatched).toEqual([]);
  });
});
