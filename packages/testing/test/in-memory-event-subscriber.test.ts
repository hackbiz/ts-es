// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/InMemoryEventSubscriber.kt
// (移植元に専用テストはない。EventSubscriber として振る舞いを検証する)
import { type ReceivedMessage, receivedMessage } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryEventSubscriber } from '../src/index.ts';

const message = (topic: string, offset = 0): ReceivedMessage =>
  receivedMessage({
    topic,
    partition: 0,
    offset,
    payload: new TextEncoder().encode('{}'),
    headers: {},
    timestamp: 0,
  });

/** 購読から n 件受け取る */
const take = async (messages: AsyncIterable<ReceivedMessage>, n: number) => {
  const received: ReceivedMessage[] = [];
  for await (const m of messages) {
    received.push(m);
    if (received.length === n) break;
  }
  return received;
};

describe('InMemoryEventSubscriber', () => {
  it('send したメッセージを、トピックが一致する購読に届ける', async () => {
    const subscriber = createInMemoryEventSubscriber();
    const counters = subscriber.subscribe(['counter-events'], 'group-a');
    const orders = subscriber.subscribe(['order-events'], 'group-a');

    await subscriber.send(message('counter-events', 1));
    await subscriber.send(message('order-events', 2));
    await subscriber.send(message('counter-events', 3));

    expect((await take(counters, 2)).map((m) => m.offset)).toEqual([1, 3]);
    expect((await take(orders, 1)).map((m) => m.offset)).toEqual([2]);
  });

  it('複数トピックを購読できる', async () => {
    const subscriber = createInMemoryEventSubscriber();
    const messages = subscriber.subscribe(['a', 'b'], 'group');

    await subscriber.send(message('a', 1));
    await subscriber.send(message('b', 2));

    expect((await take(messages, 2)).map((m) => m.topic)).toEqual(['a', 'b']);
  });

  it('受信を待っている購読に、後から send したメッセージが届く', async () => {
    const subscriber = createInMemoryEventSubscriber();
    const receiving = take(subscriber.subscribe(['a'], 'group'), 1);

    await subscriber.send(message('a', 7));

    expect((await receiving).map((m) => m.offset)).toEqual([7]);
  });

  it('購読していないトピックへの send は何もしない', async () => {
    const subscriber = createInMemoryEventSubscriber();
    await expect(subscriber.send(message('nobody'))).resolves.toBeUndefined();
  });

  it('close すると購読が終了する', async () => {
    const subscriber = createInMemoryEventSubscriber();
    const messages = subscriber.subscribe(['a'], 'group');
    await subscriber.send(message('a', 1));

    await subscriber.close();

    // 終了前に届いていたメッセージは受け取れ、その後は反復が終わる
    const received: ReceivedMessage[] = [];
    for await (const m of messages) received.push(m);
    expect(received.map((m) => m.offset)).toEqual([1]);
  });

  it('受信を待っている購読は close で終了する', async () => {
    const subscriber = createInMemoryEventSubscriber();
    const receiving = take(subscriber.subscribe(['a'], 'group'), 1);

    await subscriber.close();

    expect(await receiving).toEqual([]);
  });

  it('close 後の send はどの購読にも届かない', async () => {
    const subscriber = createInMemoryEventSubscriber();
    const messages = subscriber.subscribe(['a'], 'group');
    await subscriber.close();

    await subscriber.send(message('a'));

    expect(await take(messages, 1)).toEqual([]);
  });

  it('反復を途中で終えると購読を止める', async () => {
    const subscriber = createInMemoryEventSubscriber();
    const messages = subscriber.subscribe(['a'], 'group');
    await subscriber.send(message('a', 1));
    await take(messages, 1);

    await subscriber.send(message('a', 2));

    // 止めた購読は再び反復しても何も受け取らない
    const received: ReceivedMessage[] = [];
    for await (const m of messages) received.push(m);
    expect(received).toEqual([]);
  });

  it('同じトピックとグループで購読し直すと、以降のメッセージは新しい購読に届く', async () => {
    const subscriber = createInMemoryEventSubscriber();
    subscriber.subscribe(['a'], 'group');
    const resubscribed = subscriber.subscribe(['a'], 'group');

    await subscriber.send(message('a', 1));

    expect((await take(resubscribed, 1)).map((m) => m.offset)).toEqual([1]);
  });
});
