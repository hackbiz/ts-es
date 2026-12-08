// 移植元: framework-jdbc/src/test/kotlin/com/oghrk/es/saga/impl/jdbc/ExposedSagaStoreTest.kt
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { orderSagaState, orderSagaStateSerializer } from '../../testing/fixtures/order-saga.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresSagaStore } from '../src/index.ts';

const HOUR = 60 * 60 * 1000;

describe.runIf(await dockerTestsEnabled())('PostgresSagaStore', () => {
  const postgres = usePostgres({ truncate: ['saga_states'] });
  const setup = () =>
    createPostgresSagaStore(createPostgresDatabase(postgres.pool), orderSagaStateSerializer);

  describe('insert / load', () => {
    it('Saga の状態を保存して読み込める', async () => {
      const store = setup();
      const state = orderSagaState({
        sagaId: 'order-1',
        status: 'IN_PROGRESS',
        currentStep: 'processing_payment',
        orderId: 'order-1',
        customerId: 'customer-1',
        productId: 'product-1',
        quantity: 2,
        totalAmount: 1000,
        startedAt: new Date('2024-01-01T09:00:00.123Z'),
        timeoutAt: new Date('2024-01-01T09:05:00.123Z'),
      });

      expect(await store.insert('OrderSaga', state)).toBe(true);

      expect(await store.load('OrderSaga', 'order-1')).toEqual({ state, version: 1 });
    });

    it('存在しない Saga は undefined を返す', async () => {
      expect(await setup().load('OrderSaga', 'non-existent')).toBeUndefined();
    });
  });

  describe('insert の重複ガード', () => {
    it('同じキーの insert は拒否し、既存の状態を上書きしない(開始イベントの再配信の防壁)', async () => {
      const store = setup();
      expect(
        await store.insert(
          'OrderSaga',
          orderSagaState({
            sagaId: 'order-1',
            status: 'IN_PROGRESS',
            currentStep: 'processing_payment',
          }),
        ),
      ).toBe(true);

      // 再配信された開始イベントによる初期状態での insert
      expect(await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-1' }))).toBe(false);

      // 進行中の状態が巻き戻っていない
      expect(await store.load('OrderSaga', 'order-1')).toMatchObject({
        state: { status: 'IN_PROGRESS', currentStep: 'processing_payment' },
        version: 1,
      });
      const rows = await postgres.pool.query('SELECT count(*)::int AS count FROM saga_states');
      expect(rows.rows[0]).toEqual({ count: 1 });
    });
  });

  describe('update の楽観ロック', () => {
    it('expectedVersion が一致すれば更新し、バージョンを進める', async () => {
      const store = setup();
      const state = orderSagaState({ sagaId: 'order-1', currentStep: 'step1' });
      await store.insert('OrderSaga', state);

      expect(await store.update('OrderSaga', { ...state, currentStep: 'step2' }, 1)).toBe(true);

      expect(await store.load('OrderSaga', 'order-1')).toMatchObject({
        state: { currentStep: 'step2' },
        version: 2,
      });
    });

    it('バージョンが一致しない update は拒否し、状態を壊さない', async () => {
      const store = setup();
      const state = orderSagaState({ sagaId: 'order-1', currentStep: 'step1' });
      await store.insert('OrderSaga', state);
      expect(await store.update('OrderSaga', { ...state, currentStep: 'step2' }, 1)).toBe(true);

      // 並行遷移に負けた側(古いバージョンで更新しようとする)
      expect(await store.update('OrderSaga', { ...state, currentStep: 'conflict' }, 1)).toBe(false);

      expect(await store.load('OrderSaga', 'order-1')).toMatchObject({
        state: { currentStep: 'step2' },
        version: 2,
      });
    });
  });

  describe('findByStatus', () => {
    it('指定したステータスの Saga を取得できる', async () => {
      const store = setup();
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-1', status: 'IN_PROGRESS' }));
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-2', status: 'IN_PROGRESS' }));
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-3', status: 'COMPLETED' }));

      const inProgress = await store.findByStatus('OrderSaga', 'IN_PROGRESS');
      expect(new Set(inProgress.map((envelope) => envelope.state.sagaId))).toEqual(
        new Set(['order-1', 'order-2']),
      );
      const completed = await store.findByStatus('OrderSaga', 'COMPLETED');
      expect(completed.map((envelope) => envelope.state.sagaId)).toEqual(['order-3']);
      expect(await store.findByStatus('OrderSaga', 'FAILED')).toEqual([]);
    });
  });

  describe('findTimedOut', () => {
    it('タイムアウト時刻を過ぎた Saga を取得できる', async () => {
      const store = setup();
      const now = Date.now();
      // タイムアウトしている
      await store.insert(
        'OrderSaga',
        orderSagaState({
          sagaId: 'order-1',
          status: 'IN_PROGRESS',
          timeoutAt: new Date(now - HOUR),
        }),
      );
      // まだタイムアウトしていない
      await store.insert(
        'OrderSaga',
        orderSagaState({
          sagaId: 'order-2',
          status: 'IN_PROGRESS',
          timeoutAt: new Date(now + HOUR),
        }),
      );
      // 完了済み(タイムアウト時刻は過ぎているが対象外)
      await store.insert(
        'OrderSaga',
        orderSagaState({ sagaId: 'order-3', status: 'COMPLETED', timeoutAt: new Date(now - HOUR) }),
      );
      // タイムアウトの設定なし
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-4', status: 'IN_PROGRESS' }));

      const timedOut = await store.findTimedOut('OrderSaga');

      expect(timedOut.map((envelope) => envelope.state.sagaId)).toEqual(['order-1']);
    });

    it('FAILED / TIMED_OUT の Saga は除外する', async () => {
      const store = setup();
      const past = new Date(Date.now() - HOUR);
      await store.insert(
        'OrderSaga',
        orderSagaState({ sagaId: 'order-1', status: 'FAILED', timeoutAt: past }),
      );
      await store.insert(
        'OrderSaga',
        orderSagaState({ sagaId: 'order-2', status: 'TIMED_OUT', timeoutAt: past }),
      );

      expect(await store.findTimedOut('OrderSaga')).toEqual([]);
    });
  });

  describe('findByCorrelationId', () => {
    it('insert で保存した相関IDで取得できる', async () => {
      const store = setup();
      await store.insert(
        'OrderSaga',
        orderSagaState({ sagaId: 'order-1', correlationId: 'correlation-123' }),
      );

      const found = await store.findByCorrelationId('OrderSaga', 'correlation-123');

      expect(found?.state.sagaId).toBe('order-1');
    });

    it('update でも相関IDを書き込む', async () => {
      const store = setup();
      const state = orderSagaState({ sagaId: 'order-2' });
      await store.insert('OrderSaga', state);

      await store.update('OrderSaga', { ...state, correlationId: 'late-correlation' }, 1);

      const found = await store.findByCorrelationId('OrderSaga', 'late-correlation');
      expect(found?.state.sagaId).toBe('order-2');
    });

    it('存在しない相関IDは undefined を返す', async () => {
      expect(await setup().findByCorrelationId('OrderSaga', 'non-existent')).toBeUndefined();
    });
  });

  describe('delete', () => {
    it('Saga の状態を削除できる', async () => {
      const store = setup();
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'order-1' }));

      await store.delete('OrderSaga', 'order-1');

      expect(await store.load('OrderSaga', 'order-1')).toBeUndefined();
    });

    it('存在しない Saga の削除は何もしない', async () => {
      await expect(setup().delete('OrderSaga', 'non-existent')).resolves.toBeUndefined();
    });
  });

  describe('複数の Saga タイプ', () => {
    it('異なる Saga タイプを別々に管理できる', async () => {
      const store = setup();
      await store.insert('OrderSaga', orderSagaState({ sagaId: 'saga-1', status: 'IN_PROGRESS' }));
      await store.insert('AuditSaga', orderSagaState({ sagaId: 'saga-1', status: 'COMPLETED' }));

      expect((await store.load('OrderSaga', 'saga-1'))?.state.status).toBe('IN_PROGRESS');
      expect((await store.load('AuditSaga', 'saga-1'))?.state.status).toBe('COMPLETED');
    });
  });
});
