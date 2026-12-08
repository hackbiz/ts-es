// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemoryCommandIdempotencyStore.kt
// (移植元に専用テストはない。CommandIdempotencyStore の契約として振る舞いを検証する)
import { CommandId } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryCommandIdempotencyStore } from '../src/index.ts';

describe('createInMemoryCommandIdempotencyStore', () => {
  it('記録していない commandId は未処理と判定する', async () => {
    const store = createInMemoryCommandIdempotencyStore();

    expect(await store.isProcessed(CommandId.generate())).toBe(false);
    expect(store.size()).toBe(0);
  });

  it('markProcessed した commandId を処理済みと判定する', async () => {
    const store = createInMemoryCommandIdempotencyStore();
    const commandId = CommandId.generate();

    await store.markProcessed(commandId);

    expect(await store.isProcessed(commandId)).toBe(true);
    expect(await store.isProcessed(CommandId.generate())).toBe(false);
  });

  it('同じ commandId を複数回記録しても1件のまま(冪等)', async () => {
    const store = createInMemoryCommandIdempotencyStore();
    const commandId = CommandId.generate();

    await store.markProcessed(commandId);
    await store.markProcessed(commandId);

    expect(store.size()).toBe(1);
  });
});
