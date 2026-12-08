// 移植元: framework-jdbc/src/test/kotlin/com/oghrk/es/saga/impl/jdbc/ExposedSagaCommandStoreTest.kt
import { pendingSagaCommand } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { orderSagaState, orderSagaStateSerializer } from '../../testing/fixtures/order-saga.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import {
  createPostgresDatabase,
  createPostgresSagaCommandStore,
  createPostgresSagaStore,
} from '../src/index.ts';

const pendingCommand = (commandType = 'ReserveInventoryCommand') =>
  pendingSagaCommand({
    sagaType: 'OrderSaga',
    sagaId: 'order-1',
    commandType,
    commandId: crypto.randomUUID(),
    payload: new TextEncoder().encode('{}'),
  });

describe.runIf(await dockerTestsEnabled())('PostgresSagaCommandStore', () => {
  const postgres = usePostgres({ truncate: ['saga_pending_commands', 'saga_states'] });
  const setup = () => {
    const database = createPostgresDatabase(postgres.pool);
    return {
      store: createPostgresSagaCommandStore(database),
      sagaStore: createPostgresSagaStore(database, orderSagaStateSerializer),
    };
  };
  const countCommands = async () =>
    (await postgres.pool.query('SELECT count(*)::int AS count FROM saga_pending_commands')).rows[0];

  describe('saveAll / findPending', () => {
    it('保存したコマンドを作成順に読み戻せる', async () => {
      const { store } = setup();
      const first = pendingSagaCommand({
        ...pendingCommand('ReserveInventoryCommand'),
        createdAt: new Date('2024-01-01T09:00:00.123Z'),
      });
      const second = pendingCommand('ProcessPaymentCommand');

      await store.saveAll([first, second]);

      const pending = await store.findPending();
      expect(pending).toEqual([first, second]);
      expect(pending[0]?.payload).toBeInstanceOf(Uint8Array);
      expect(await store.findPending(1)).toEqual([first]);
    });
  });

  describe('リトライ / DEAD のステータス遷移', () => {
    it('失敗は PENDING のままリトライの対象で、上限を超えたら DEAD になる', async () => {
      const { store } = setup();
      const command = pendingCommand();
      await store.saveAll([command]);

      expect(await store.markAsFailed(command.id, 'boom1', 1)).toBe('PENDING');
      expect(await store.findPending()).toEqual([
        { ...command, retryCount: 1, errorMessage: 'boom1' },
      ]);

      expect(await store.markAsFailed(command.id, 'boom2', 1)).toBe('DEAD');
      expect(await store.findPending()).toEqual([]);
    });

    it('配送済みのコマンドは findPending の対象外になる', async () => {
      const { store } = setup();
      const command = pendingCommand();
      await store.saveAll([command]);

      await store.markAsProcessed(command.id);

      expect(await store.findPending()).toEqual([]);
      // PENDING 以外は markAsFailed で変更しない
      expect(await store.markAsFailed(command.id, 'late', 1)).toBe('PROCESSED');
    });

    it('存在しない ID の markAsFailed は例外を投げる', async () => {
      await expect(setup().store.markAsFailed('missing', 'boom', 1)).rejects.toThrow('missing');
    });

    it('並行 markAsFailed でも retryCount が正確に数えられる(単一 UPDATE の式)', async () => {
      const { store } = setup();
      const command = pendingCommand();
      await store.saveAll([command]);

      await Promise.all(Array.from({ length: 10 }, () => store.markAsFailed(command.id, 'x', 100)));

      expect((await store.findPending())[0]?.retryCount).toBe(10);
    });
  });

  describe('deleteProcessed', () => {
    it('指定時刻より前に配送済みになったコマンドだけを削除する', async () => {
      const { store } = setup();
      const processed = pendingCommand();
      await store.saveAll([processed, pendingCommand('ProcessPaymentCommand')]);
      await store.markAsProcessed(processed.id);

      await store.deleteProcessed(new Date(Date.now() - 60_000));
      expect(await countCommands()).toEqual({ count: 2 });
      await store.deleteProcessed(new Date(Date.now() + 60_000));
      expect(await countCommands()).toEqual({ count: 1 });
    });
  });

  describe('updateWithCommands の原子性', () => {
    it('状態の更新に成功したときだけコマンドを保存する', async () => {
      const { store, sagaStore } = setup();
      const state = orderSagaState({ sagaId: 'order-1', currentStep: 'step1' });
      await sagaStore.insert('OrderSaga', state);

      const ok = await sagaStore.updateWithCommands(
        'OrderSaga',
        { ...state, currentStep: 'step2' },
        1,
        [pendingCommand()],
        store,
      );

      expect(ok).toBe(true);
      expect(await store.findPending()).toHaveLength(1);
    });

    it('バージョン競合で状態の更新が拒否された場合、コマンドは保存しない', async () => {
      const { store, sagaStore } = setup();
      const state = orderSagaState({ sagaId: 'order-1', currentStep: 'step1' });
      await sagaStore.insert('OrderSaga', state);

      const ok = await sagaStore.updateWithCommands(
        'OrderSaga',
        { ...state, currentStep: 'conflict' },
        99,
        [pendingCommand()],
        store,
      );

      expect(ok).toBe(false);
      expect(await countCommands()).toEqual({ count: 0 });
    });

    it('コマンドの保存に失敗したら状態の更新もロールバックする', async () => {
      const { store, sagaStore } = setup();
      const state = orderSagaState({ sagaId: 'order-1', currentStep: 'step1' });
      await sagaStore.insert('OrderSaga', state);
      const duplicate = pendingCommand();
      await store.saveAll([duplicate]);

      // 同じ id のコマンドは一意制約違反になる
      await expect(
        sagaStore.updateWithCommands(
          'OrderSaga',
          { ...state, currentStep: 'step2' },
          1,
          [duplicate],
          store,
        ),
      ).rejects.toThrow();

      expect(await sagaStore.load('OrderSaga', 'order-1')).toMatchObject({
        state: { currentStep: 'step1' },
        version: 1,
      });
      expect(await countCommands()).toEqual({ count: 1 });
    });
  });
});
