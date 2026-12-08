// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/InMemorySagaStore.kt
// (移植元には単体テストが無いため、PostgreSQL 実装のテスト(ExposedSagaStoreTest)と同じ契約を
// インメモリ実装で検証する)
import { pendingSagaCommand } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { orderSagaState } from '../fixtures/order-saga.ts';
import { createInMemorySagaCommandStore, createInMemorySagaStore } from '../src/index.ts';

const HOUR = 60 * 60 * 1000;

describe('createInMemorySagaStore', () => {
  describe('insert / load', () => {
    it('Saga の状態をバージョン 1 で保存して読み込める', async () => {
      const store = createInMemorySagaStore();
      const state = orderSagaState({
        sagaId: 'order-1',
        status: 'IN_PROGRESS',
        orderId: 'order-1',
      });

      expect(await store.insert('OrderSaga', state)).toBe(true);

      expect(await store.load('OrderSaga', 'order-1')).toEqual({ state, version: 1 });
    });

    it('存在しない Saga は undefined を返す', async () => {
      expect(await createInMemorySagaStore().load('OrderSaga', 'non-existent')).toBeUndefined();
    });

    it('同じキーの insert は拒否し、既存の状態を上書きしない(開始イベントの再配信の防壁)', async () => {
      const store = createInMemorySagaStore();
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-1', status: 'IN_PROGRESS' }));

      expect(await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-1' }))).toBe(false);

      expect(await store.load('OrderSaga', 'order-1')).toMatchObject({
        state: { status: 'IN_PROGRESS' },
        version: 1,
      });
    });
  });

  describe('update の楽観ロック', () => {
    it('expectedVersion が一致すれば更新してバージョンを進める', async () => {
      const store = createInMemorySagaStore();
      const state = orderSagaState({ sagaId: 'order-1', currentStep: 'step1' });
      await store.insert('OrderSaga', state);

      expect(await store.update('OrderSaga', { ...state, currentStep: 'step2' }, 1)).toBe(true);

      expect(await store.load('OrderSaga', 'order-1')).toMatchObject({
        state: { currentStep: 'step2' },
        version: 2,
      });
    });

    it('バージョンが一致しない、または存在しない Saga の update は拒否する', async () => {
      const store = createInMemorySagaStore();
      const state = orderSagaState({ sagaId: 'order-1', currentStep: 'step1' });
      await store.insert('OrderSaga', state);
      await store.update('OrderSaga', { ...state, currentStep: 'step2' }, 1);

      expect(await store.update('OrderSaga', { ...state, currentStep: 'conflict' }, 1)).toBe(false);
      expect(await store.update('OrderSaga', orderSagaState({ sagaId: 'missing' }), 1)).toBe(false);

      expect(await store.load('OrderSaga', 'order-1')).toMatchObject({
        state: { currentStep: 'step2' },
        version: 2,
      });
    });
  });

  describe('updateWithCommands', () => {
    const command = () =>
      pendingSagaCommand({
        sagaType: 'OrderSaga',
        sagaId: 'order-1',
        commandType: 'ReserveInventoryCommand',
        commandId: 'cmd-1',
        payload: new Uint8Array(),
      });

    it('状態の更新に成功したときだけコマンドを保存する', async () => {
      const store = createInMemorySagaStore();
      const commandStore = createInMemorySagaCommandStore();
      const state = orderSagaState({ sagaId: 'order-1' });
      await store.insert('OrderSaga', state);

      expect(
        await store.updateWithCommands('OrderSaga', state, 99, [command()], commandStore),
      ).toBe(false);
      expect(commandStore.all()).toEqual([]);

      expect(await store.updateWithCommands('OrderSaga', state, 1, [command()], commandStore)).toBe(
        true,
      );
      expect(await commandStore.findPending()).toHaveLength(1);
    });
  });

  describe('findByStatus', () => {
    it('指定したステータスの Saga を検索できる', async () => {
      const store = createInMemorySagaStore();
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-1', status: 'IN_PROGRESS' }));
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-2', status: 'IN_PROGRESS' }));
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-3', status: 'COMPLETED' }));
      await store.insert('AuditSaga', orderSagaState({ sagaId: 'order-4', status: 'IN_PROGRESS' }));

      const ids = async (status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED') =>
        (await store.findByStatus('OrderSaga', status)).map((found) => found.state.sagaId);

      expect(await ids('IN_PROGRESS')).toEqual(['order-1', 'order-2']);
      expect(await ids('COMPLETED')).toEqual(['order-3']);
      expect(await ids('FAILED')).toEqual([]);
    });
  });

  describe('findTimedOut', () => {
    it('タイムアウト時刻を過ぎた、終了していない Saga を検索する', async () => {
      const store = createInMemorySagaStore();
      const now = Date.now();
      const saga = (
        sagaId: string,
        status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' | 'TIMED_OUT',
        timeoutAt?: number,
      ) =>
        store.insert(
          'OrderSaga',
          orderSagaState({
            sagaId,
            status,
            ...(timeoutAt !== undefined && { timeoutAt: new Date(timeoutAt) }),
          }),
        );
      await saga('timed-out', 'IN_PROGRESS', now - HOUR);
      await saga('active', 'IN_PROGRESS', now + HOUR);
      await saga('completed', 'COMPLETED', now - HOUR);
      await saga('failed', 'FAILED', now - HOUR);
      await saga('already-timed-out', 'TIMED_OUT', now - HOUR);
      await saga('no-timeout', 'IN_PROGRESS');

      const timedOut = await store.findTimedOut('OrderSaga');

      expect(timedOut.map((found) => found.state.sagaId)).toEqual(['timed-out']);
    });
  });

  describe('findByCorrelationId', () => {
    it('相関IDで検索でき、update で設定した相関IDでも検索できる', async () => {
      const store = createInMemorySagaStore();
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-1', correlationId: 'c-1' }));
      const late = orderSagaState({ sagaId: 'order-2' });
      await store.insert('OrderSaga', late);
      await store.update('OrderSaga', { ...late, correlationId: 'late' }, 1);

      expect((await store.findByCorrelationId('OrderSaga', 'c-1'))?.state.sagaId).toBe('order-1');
      expect((await store.findByCorrelationId('OrderSaga', 'late'))?.state.sagaId).toBe('order-2');
      expect(await store.findByCorrelationId('OrderSaga', 'non-existent')).toBeUndefined();
    });
  });

  describe('delete', () => {
    it('Saga の状態を削除でき、存在しない Saga の削除は何もしない', async () => {
      const store = createInMemorySagaStore();
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-1' }));

      await store.delete('OrderSaga', 'order-1');
      await store.delete('OrderSaga', 'non-existent');

      expect(await store.load('OrderSaga', 'order-1')).toBeUndefined();
    });
  });

  it('異なる Saga タイプを別々に管理できる', async () => {
    const store = createInMemorySagaStore();
    await store.insert('OrderSaga', orderSagaState({ sagaId: 'saga-1', status: 'IN_PROGRESS' }));
    await store.insert('AuditSaga', orderSagaState({ sagaId: 'saga-1', status: 'COMPLETED' }));

    expect((await store.load('OrderSaga', 'saga-1'))?.state.status).toBe('IN_PROGRESS');
    expect((await store.load('AuditSaga', 'saga-1'))?.state.status).toBe('COMPLETED');
  });
});
