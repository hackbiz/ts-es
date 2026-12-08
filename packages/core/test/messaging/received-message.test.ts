// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/messaging/ReceivedMessageTest.kt
// equals / hashCode のケースは Kotlin の ByteArray の参照比較を補うためのもので、TypeScript には対応する概念がないため移植しない
import { describe, expect, it } from 'vitest';
import { receivedMessage } from '../../src/index.ts';

const message = (commit?: () => Promise<void>) =>
  receivedMessage({
    topic: 't',
    partition: 0,
    offset: 0,
    key: 'k',
    payload: new Uint8Array([1, 2, 3]),
    headers: { eventType: 'E' },
    timestamp: 1000,
    ...(commit !== undefined && { commit }),
  });

describe('receivedMessage', () => {
  it('commit が指定されていれば呼び出す', async () => {
    let committed = false;
    const m = message(async () => {
      committed = true;
    });

    await m.commit();

    expect(committed).toBe(true);
  });

  it('commit が指定されていなければ何もしない', async () => {
    await expect(message().commit()).resolves.toBeUndefined();
  });

  it('メッセージの内容をそのまま保持する', () => {
    const m = message();

    expect(m).toMatchObject({
      topic: 't',
      partition: 0,
      offset: 0,
      key: 'k',
      payload: new Uint8Array([1, 2, 3]),
      headers: { eventType: 'E' },
      timestamp: 1000,
    });
  });
});
