// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemorySagaCommandStore.kt
// (移植元には単体テストが無いため、PostgreSQL 実装のテスト(ExposedSagaCommandStoreTest)と同じ契約を
// インメモリ実装で検証する)
import { pendingSagaCommand } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { createInMemorySagaCommandStore } from '../src/index.ts';

const command = (commandType = 'ReserveInventoryCommand') =>
  pendingSagaCommand({
    sagaType: 'OrderSaga',
    sagaId: 'order-1',
    commandType,
    commandId: `cmd-${commandType}`,
    payload: new TextEncoder().encode('{}'),
  });

describe('createInMemorySagaCommandStore', () => {
  it('pendingSagaCommand は既定値を補う', () => {
    expect(command()).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      status: 'PENDING',
      retryCount: 0,
      createdAt: expect.any(Date),
    });
  });

  it('PENDING のコマンドを作成順に limit 件まで返す', async () => {
    const store = createInMemorySagaCommandStore();
    await store.saveAll([command('A'), command('B'), command('C')]);

    expect((await store.findPending(2)).map((found) => found.commandType)).toEqual(['A', 'B']);
  });

  it('失敗は PENDING のままリトライ対象で、上限を超えると DEAD になる', async () => {
    const store = createInMemorySagaCommandStore();
    const saved = command();
    await store.saveAll([saved]);

    expect(await store.markAsFailed(saved.id, 'boom1', 1)).toBe('PENDING');
    expect(await store.findPending()).toMatchObject([{ retryCount: 1, errorMessage: 'boom1' }]);

    expect(await store.markAsFailed(saved.id, 'boom2', 1)).toBe('DEAD');
    expect(await store.findPending()).toEqual([]);
  });

  it('配送済みのコマンドは findPending の対象外で、markAsFailed で変更されない', async () => {
    const store = createInMemorySagaCommandStore();
    const saved = command();
    await store.saveAll([saved]);
    await store.markAsProcessed(saved.id);

    expect(await store.findPending()).toEqual([]);
    expect(await store.markAsFailed(saved.id, 'late', 1)).toBe('PROCESSED');
    expect(store.all()).toMatchObject([{ status: 'PROCESSED', processedAt: expect.any(Date) }]);
  });

  it('存在しない ID の markAsFailed は例外を投げる', async () => {
    await expect(
      createInMemorySagaCommandStore().markAsFailed('missing', 'boom', 1),
    ).rejects.toThrow('missing');
  });

  it('指定時刻より前に配送済みになったコマンドだけを削除する', async () => {
    const store = createInMemorySagaCommandStore();
    const processed = command('A');
    await store.saveAll([processed, command('B')]);
    await store.markAsProcessed(processed.id);

    await store.deleteProcessed(new Date(Date.now() - 60_000));
    expect(store.all()).toHaveLength(2);

    await store.deleteProcessed(new Date(Date.now() + 60_000));
    expect(store.all().map((found) => found.commandType)).toEqual(['B']);
  });
});
