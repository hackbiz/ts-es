// 移植元:
// - framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/OrderSaga.kt
// - framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/TestSerializers.kt
//   (TestSagaStateSerializer / TestSagaCommandSerializer)
//
// Saga はイベントの `type` で分岐するため、移植元のイベントが持つ集約ID(orderAggregateId)は持たない
import {
  CommandId,
  defineSaga,
  jsonPayloadCodec,
  type SagaCommand,
  type SagaCommandSerializer,
  type SagaState,
  type SagaStateSerializer,
  type SagaStatus,
  SagaTransition,
  sagaError,
} from '@ts-es/core';
import { z } from 'zod';

export type OrderPlaced = {
  readonly type: 'OrderPlaced';
  readonly orderId: string;
  readonly customerId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly totalAmount: number;
};

export type InventoryReserved = {
  readonly type: 'InventoryReserved';
  readonly orderId: string;
  readonly productId: string;
  readonly quantity: number;
};

export type InventoryReservationFailed = {
  readonly type: 'InventoryReservationFailed';
  readonly orderId: string;
  readonly reason: string;
};

export type PaymentCompleted = {
  readonly type: 'PaymentCompleted';
  readonly orderId: string;
  readonly paymentId: string;
  readonly amount: number;
};

export type PaymentFailed = {
  readonly type: 'PaymentFailed';
  readonly orderId: string;
  readonly reason: string;
};

/** 注文 Saga 用のイベント */
export type OrderSagaEvent =
  | OrderPlaced
  | InventoryReserved
  | InventoryReservationFailed
  | PaymentCompleted
  | PaymentFailed;

export type ReserveInventoryCommand = SagaCommand & {
  readonly type: 'ReserveInventoryCommand';
  readonly orderId: string;
  readonly productId: string;
  readonly quantity: number;
};

export type ProcessPaymentCommand = SagaCommand & {
  readonly type: 'ProcessPaymentCommand';
  readonly orderId: string;
  readonly customerId: string;
  readonly amount: number;
};

export type ReleaseInventoryCommand = SagaCommand & {
  readonly type: 'ReleaseInventoryCommand';
  readonly orderId: string;
  readonly productId: string;
  readonly quantity: number;
};

export type CancelOrderCommand = SagaCommand & {
  readonly type: 'CancelOrderCommand';
  readonly orderId: string;
  readonly reason: string;
};

/** 注文 Saga が発行するコマンド */
export type OrderSagaCommand =
  | ReserveInventoryCommand
  | ProcessPaymentCommand
  | ReleaseInventoryCommand
  | CancelOrderCommand;

/** コマンドの初期値。commandId を省略すると構築時に一度だけ生成する */
type CommandInit<C extends SagaCommand> = Omit<C, 'type' | 'commandId'> & {
  readonly commandId?: CommandId;
};

export const reserveInventoryCommand = (
  init: CommandInit<ReserveInventoryCommand>,
): ReserveInventoryCommand => ({
  ...init,
  type: 'ReserveInventoryCommand',
  commandId: init.commandId ?? CommandId.generate(),
});

export const processPaymentCommand = (
  init: CommandInit<ProcessPaymentCommand>,
): ProcessPaymentCommand => ({
  ...init,
  type: 'ProcessPaymentCommand',
  commandId: init.commandId ?? CommandId.generate(),
});

export const releaseInventoryCommand = (
  init: CommandInit<ReleaseInventoryCommand>,
): ReleaseInventoryCommand => ({
  ...init,
  type: 'ReleaseInventoryCommand',
  commandId: init.commandId ?? CommandId.generate(),
});

export const cancelOrderCommand = (init: CommandInit<CancelOrderCommand>): CancelOrderCommand => ({
  ...init,
  type: 'CancelOrderCommand',
  commandId: init.commandId ?? CommandId.generate(),
});

/** 注文 Saga の状態 */
export type OrderSagaState = SagaState & {
  readonly orderId: string;
  readonly customerId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly totalAmount: number;
  readonly paymentId?: string;
  readonly failureReason?: string;
};

/** 移植元のデフォルト引数に合わせた状態を作る */
export const orderSagaState = (
  init: { readonly sagaId: string } & Partial<OrderSagaState>,
): OrderSagaState => ({
  status: 'STARTED',
  currentStep: 'order_placed',
  startedAt: new Date(),
  orderId: '',
  customerId: '',
  productId: '',
  quantity: 0,
  totalAmount: 0,
  ...init,
});

const withStep = (
  state: OrderSagaState,
  currentStep: string,
  status: SagaStatus = 'IN_PROGRESS',
): OrderSagaState => ({ ...state, currentStep, status });

/** 注文 Saga。`sagaTimeout`(ミリ秒)は開始時に timeoutAt を決めるのに使う */
export const orderSaga = (sagaTimeout = 5 * 60 * 1000) =>
  defineSaga<OrderSagaState, OrderSagaEvent>({
    sagaType: 'OrderSaga',
    handledEventTypes: [
      'OrderPlaced',
      'InventoryReserved',
      'InventoryReservationFailed',
      'PaymentCompleted',
      'PaymentFailed',
    ],
    timeout: sagaTimeout,
    shouldStart: (event) => event.type === 'OrderPlaced',
    extractSagaId: (event) => event.orderId,
    createInitialState: (event) => {
      if (event.type !== 'OrderPlaced')
        throw new Error(`開始イベントではありません: ${event.type}`);
      const now = Date.now();
      return orderSagaState({
        sagaId: event.orderId,
        orderId: event.orderId,
        customerId: event.customerId,
        productId: event.productId,
        quantity: event.quantity,
        totalAmount: event.totalAmount,
        startedAt: new Date(now),
        timeoutAt: new Date(now + sagaTimeout),
      });
    },
    handle: (state, event) => {
      switch (event.type) {
        case 'OrderPlaced':
          return SagaTransition.proceed(withStep(state, 'reserving_inventory'), [
            reserveInventoryCommand({
              orderId: event.orderId,
              productId: event.productId,
              quantity: event.quantity,
            }),
          ]);
        case 'InventoryReserved':
          return SagaTransition.proceed(withStep(state, 'processing_payment'), [
            processPaymentCommand({
              orderId: state.orderId,
              customerId: state.customerId,
              amount: state.totalAmount,
            }),
          ]);
        case 'InventoryReservationFailed':
          return SagaTransition.compensate(
            { ...withStep(state, 'failed', 'FAILED'), failureReason: event.reason },
            [
              cancelOrderCommand({
                orderId: state.orderId,
                reason: `Inventory reservation failed: ${event.reason}`,
              }),
            ],
          );
        case 'PaymentCompleted':
          return SagaTransition.complete({
            ...withStep(state, 'completed', 'COMPLETED'),
            paymentId: event.paymentId,
          });
        case 'PaymentFailed':
          return SagaTransition.compensate(withStep(state, 'compensating', 'COMPENSATING'), [
            releaseInventoryCommand({
              orderId: state.orderId,
              productId: state.productId,
              quantity: state.quantity,
            }),
            cancelOrderCommand({
              orderId: state.orderId,
              reason: `Payment failed: ${event.reason}`,
            }),
          ]);
      }
    },
    onTimeout: (state) =>
      SagaTransition.fail(
        withStep(state, 'timed_out', 'TIMED_OUT'),
        sagaError('TIMEOUT', `Saga timed out at step: ${state.currentStep}`),
      ),
  });

const SAGA_STATUSES = [
  'STARTED',
  'IN_PROGRESS',
  'COMPENSATING',
  'COMPLETED',
  'FAILED',
  'TIMED_OUT',
] as const satisfies readonly SagaStatus[];

const orderSagaStateSchema = z.object({
  sagaId: z.string(),
  status: z.enum(SAGA_STATUSES),
  currentStep: z.string(),
  startedAt: z.coerce.date(),
  timeoutAt: z.coerce.date().optional(),
  correlationId: z.string().optional(),
  orderId: z.string(),
  customerId: z.string(),
  productId: z.string(),
  quantity: z.number(),
  totalAmount: z.number(),
  paymentId: z.string().optional(),
  failureReason: z.string().optional(),
});

/** OrderSagaState を JSON で扱うシリアライザ(移植元の TestSagaStateSerializer に相当) */
export const orderSagaStateSerializer: SagaStateSerializer = {
  serialize: (state) => jsonPayloadCodec.encode(state),
  deserialize: (payload) => {
    const { timeoutAt, correlationId, paymentId, failureReason, ...state } =
      orderSagaStateSchema.parse(jsonPayloadCodec.decode(payload));
    return {
      ...state,
      ...(timeoutAt !== undefined && { timeoutAt }),
      ...(correlationId !== undefined && { correlationId }),
      ...(paymentId !== undefined && { paymentId }),
      ...(failureReason !== undefined && { failureReason }),
    } satisfies OrderSagaState;
  },
};

const commandId = z.string().transform((value) => CommandId.unsafeFrom(value));

const orderSagaCommandSchemas = {
  ReserveInventoryCommand: z.object({
    commandId,
    orderId: z.string(),
    productId: z.string(),
    quantity: z.number(),
  }),
  ProcessPaymentCommand: z.object({
    commandId,
    orderId: z.string(),
    customerId: z.string(),
    amount: z.number(),
  }),
  ReleaseInventoryCommand: z.object({
    commandId,
    orderId: z.string(),
    productId: z.string(),
    quantity: z.number(),
  }),
  CancelOrderCommand: z.object({ commandId, orderId: z.string(), reason: z.string() }),
};

const isOrderSagaCommandType = (
  commandType: string,
): commandType is keyof typeof orderSagaCommandSchemas => commandType in orderSagaCommandSchemas;

/** 注文 Saga のコマンドを JSON で扱うシリアライザ(移植元の TestSagaCommandSerializer に相当) */
export const orderSagaCommandSerializer: SagaCommandSerializer = {
  serialize: ({ type, ...command }) => {
    if (!isOrderSagaCommandType(type)) throw new Error(`Unknown saga command: ${type}`);
    return jsonPayloadCodec.encode(command);
  },
  deserialize: (payload, commandType) => {
    if (!isOrderSagaCommandType(commandType)) {
      throw new Error(`Unknown saga command: ${commandType}`);
    }
    return {
      type: commandType,
      ...orderSagaCommandSchemas[commandType].parse(jsonPayloadCodec.decode(payload)),
    };
  },
};
