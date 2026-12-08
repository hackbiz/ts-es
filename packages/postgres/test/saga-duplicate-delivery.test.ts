// 移植元: integration-tests/src/test/kotlin/com/oghrk/es/integration/SagaDuplicateDeliveryTest.kt
//
// Saga の開始イベントの二重配信 + コマンドのディスパッチ失敗の注入(移植元は SQLite。PostgreSQL で検証する)。
// at-least-once 配信を前提に、次を検証する:
// - 開始イベントが二重に配信されても Saga の状態は 1 つで、巻き戻らない
// - ディスパッチに失敗してもコマンドは失われずに回収され、効果は exactly-once
//   (commandId による重複排除が成立する = 永続化した ID が再配送でも同じ)
import {
  CommandId,
  createSagaCommandDelivery,
  createSagaManager,
  defineSaga,
  jsonPayloadCodec,
  type SagaCommand,
  type SagaCommandDispatcher,
  type SagaCommandSerializer,
  type SagaState,
  type SagaStateSerializer,
  SagaTransition,
} from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import {
  createPostgresDatabase,
  createPostgresSagaCommandStore,
  createPostgresSagaStore,
} from '../src/index.ts';

type ItemNumbered = {
  readonly type: 'ItemNumbered';
  readonly itemId: string;
  readonly sequence: number;
};

type ProcessItemCommand = SagaCommand & {
  readonly type: 'ProcessItemCommand';
  readonly itemId: string;
};

const processItemCommand = (itemId: string): ProcessItemCommand => ({
  type: 'ProcessItemCommand',
  commandId: CommandId.generate(),
  itemId,
});

/** ItemNumbered(sequence = 1)で開始し、ProcessItemCommand を 1 つ発行する Saga */
const itemSaga = defineSaga<SagaState, ItemNumbered>({
  sagaType: 'ItemSaga',
  handledEventTypes: ['ItemNumbered'],
  shouldStart: (event) => event.sequence === 1,
  extractSagaId: (event) => event.itemId,
  createInitialState: (event) => ({
    sagaId: event.itemId,
    status: 'STARTED',
    currentStep: 'started',
    startedAt: new Date(),
  }),
  handle: (state, event) =>
    event.sequence === 1
      ? SagaTransition.proceed({ ...state, status: 'IN_PROGRESS', currentStep: 'processing' }, [
          processItemCommand(state.sagaId),
        ])
      : SagaTransition.ignore(state),
});

const itemSagaStateSerializer: SagaStateSerializer = {
  serialize: (state) => jsonPayloadCodec.encode(state),
  deserialize: (payload) =>
    z
      .object({
        sagaId: z.string(),
        status: z.enum([
          'STARTED',
          'IN_PROGRESS',
          'COMPENSATING',
          'COMPLETED',
          'FAILED',
          'TIMED_OUT',
        ]),
        currentStep: z.string(),
        startedAt: z.coerce.date(),
      })
      .parse(jsonPayloadCodec.decode(payload)),
};

const processItemCommandSchema = z.object({
  commandId: z.string().transform((value) => CommandId.unsafeFrom(value)),
  itemId: z.string(),
});

const processItemCommandSerializer: SagaCommandSerializer = {
  serialize: ({ type: _type, ...command }) => jsonPayloadCodec.encode(command),
  deserialize: (payload, commandType) => {
    if (commandType !== 'ProcessItemCommand') {
      throw new Error(`Unknown command type: ${commandType}`);
    }
    return {
      type: commandType,
      ...processItemCommandSchema.parse(jsonPayloadCodec.decode(payload)),
    };
  },
};

describe.runIf(await dockerTestsEnabled())('Saga の重複配信', () => {
  const postgres = usePostgres({ truncate: ['saga_states', 'saga_pending_commands'] });

  describe('シナリオ④: 開始イベントの二重配信 + ディスパッチ失敗の注入', () => {
    it('Saga の状態は 1 つで巻き戻らず、コマンドの効果は exactly-once', async () => {
      const database = createPostgresDatabase(postgres.pool);
      const sagaStore = createPostgresSagaStore(database, itemSagaStateSerializer);
      const commandStore = createPostgresSagaCommandStore(database);

      // ディスパッチの失敗を注入できるディスパッチャー。効果は commandId で重複排除する(冪等ストア相当)
      let failDispatch = true;
      const appliedCommandIds = new Set<string>();
      let dispatchAttempts = 0;
      const dispatcher: SagaCommandDispatcher = {
        dispatch: async (command) => {
          dispatchAttempts++;
          if (failDispatch) throw new Error('injected dispatch failure');
          appliedCommandIds.add(command.commandId);
        },
      };
      const delivery = createSagaCommandDelivery({
        commandStore,
        serializer: processItemCommandSerializer,
        dispatcher,
        maxRetryCount: 10,
        // 注入した失敗のログはテストの出力に出さない
        logger: { warn: () => {}, error: () => {} },
      });
      const manager = createSagaManager({
        sagaStore,
        sagas: [itemSaga],
        config: { commandDispatcher: dispatcher, commandDelivery: delivery },
      });

      const itemId = crypto.randomUUID();
      const startEvent: ItemNumbered = { type: 'ItemNumbered', itemId, sequence: 1 };

      // 1. 開始イベント(ディスパッチは失敗するが、状態遷移とコマンドの保存は成功する)
      await manager.handle(startEvent);

      const afterStart = await sagaStore.load('ItemSaga', itemId);
      expect(afterStart?.state.currentStep).toBe('processing');
      expect(afterStart?.state.status).toBe('IN_PROGRESS');
      const pending = await commandStore.findPending();
      expect(pending).toHaveLength(1);
      const persistedCommandId = pending[0]?.commandId;

      // 2. 開始イベントの再配信(at-least-once)
      await manager.handle(startEvent);

      // 状態は巻き戻らず 1 つのまま、コマンドも重複しない
      const afterDuplicate = await sagaStore.load('ItemSaga', itemId);
      expect(afterDuplicate?.state.currentStep).toBe('processing');
      expect(afterDuplicate?.version).toBe(afterStart?.version);
      expect(await count('saga_states')).toBe(1);
      expect(await commandStore.findPending()).toHaveLength(1);

      // 3. 障害の回復後、ワーカー相当の processOnce がコマンドを回収して配送する
      failDispatch = false;
      expect(await delivery.processOnce()).toBe(1);

      // 効果は exactly-once(永続化した commandId がそのまま使われ、重複排除が成立する)
      expect([...appliedCommandIds]).toEqual([persistedCommandId]);

      // 4. 以降のポーリングでは再配送しない
      expect(await delivery.processOnce()).toBe(0);
      expect(appliedCommandIds.size).toBe(1);
      expect(await count('saga_pending_commands')).toBe(1);
      expect(await commandStore.findPending()).toHaveLength(0);
      expect(dispatchAttempts).toBe(2); // 即時ディスパッチ(失敗)+ 回収(成功)
    });
  });

  const count = async (table: string) => {
    const { rows } = await postgres.pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM ${table}`,
    );
    return Number(rows[0]?.count);
  };
});
