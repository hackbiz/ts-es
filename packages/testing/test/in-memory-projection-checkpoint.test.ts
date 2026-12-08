// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/testfixtures/InMemoryProjectionCheckpoint.kt
// (移植元には単体テストが無いため、ProjectionCheckpoint の契約をインメモリ実装で検証する)
import { describe, expect, it } from 'vitest';
import { createInMemoryProjectionCheckpoint } from '../src/index.ts';

describe('createInMemoryProjectionCheckpoint', () => {
  it('処理履歴が無ければ 0 を返す', async () => {
    expect(await createInMemoryProjectionCheckpoint().getLastProcessedPosition('p')).toBe(0);
  });

  it('保存したポジションを Projector ごとに返し、上書きできる', async () => {
    const checkpoint = createInMemoryProjectionCheckpoint();

    await checkpoint.saveCheckpoint('p1', 3);
    await checkpoint.saveCheckpoint('p2', 5);
    await checkpoint.saveCheckpoint('p1', 4);

    expect(await checkpoint.getLastProcessedPosition('p1')).toBe(4);
    expect(await checkpoint.getAllCheckpoints()).toEqual(
      new Map([
        ['p1', 4],
        ['p2', 5],
      ]),
    );
  });

  it('削除すると処理履歴が無い状態に戻る', async () => {
    const checkpoint = createInMemoryProjectionCheckpoint();
    await checkpoint.saveCheckpoint('p', 3);

    await checkpoint.deleteCheckpoint('p');

    expect(await checkpoint.getLastProcessedPosition('p')).toBe(0);
    expect(await checkpoint.getAllCheckpoints()).toEqual(new Map());
  });

  it('getAllCheckpoints は呼び出し時点のコピーを返す', async () => {
    const checkpoint = createInMemoryProjectionCheckpoint();
    await checkpoint.saveCheckpoint('p', 1);
    const snapshot = await checkpoint.getAllCheckpoints();

    await checkpoint.saveCheckpoint('p', 2);

    expect(snapshot.get('p')).toBe(1);
  });
});
