// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/InMemoryEventSubscriber.kt
import type { EventSubscriber, ReceivedMessage } from '@ts-es/core';

/**
 * テスト用の EventSubscriber
 *
 * Kafka 不要で、テストコードから `send` でメッセージを注入できる。メッセージは上限なくバッファされる。
 *
 * - 同じトピックの集合とグループで購読し直すと、前の購読は終了し、以降のメッセージは新しい購読に届く
 * - `close` すると全購読が終了する。終了前に届いていたメッセージは受け取れる
 */
export function createInMemoryEventSubscriber(): EventSubscriber & {
  /** 登録済みの購読のうち、トピックが一致するものにメッセージを届ける */
  send(message: ReceivedMessage): Promise<void>;
} {
  const subscriptions = new Map<string, Subscription>();

  return {
    subscribe: (topics, groupId) => {
      const key = JSON.stringify([[...new Set(topics)].sort(), groupId]);
      subscriptions.get(key)?.end();
      const subscription = createSubscription(new Set(topics));
      subscriptions.set(key, subscription);
      return iterate(subscription, () => {
        if (subscriptions.get(key) === subscription) subscriptions.delete(key);
      });
    },
    send: async (message) => {
      for (const subscription of subscriptions.values()) {
        if (subscription.topics.has(message.topic)) subscription.push(message);
      }
    },
    close: async () => {
      for (const subscription of subscriptions.values()) subscription.end();
      subscriptions.clear();
    },
  };
}

type Subscription = {
  readonly topics: ReadonlySet<string>;
  push(message: ReceivedMessage): void;
  /** 以降のメッセージを受け付けない。バッファ済みのメッセージは受け取れる */
  end(): void;
  /** 次のメッセージを待つ。終了していてバッファが空なら undefined */
  next(): Promise<ReceivedMessage | undefined>;
};

function createSubscription(topics: ReadonlySet<string>): Subscription {
  const buffer: ReceivedMessage[] = [];
  let ended = false;
  let wake: (() => void) | undefined;
  const notify = () => {
    wake?.();
    wake = undefined;
  };

  return {
    topics,
    push: (message) => {
      if (ended) return;
      buffer.push(message);
      notify();
    },
    end: () => {
      ended = true;
      notify();
    },
    next: async () => {
      while (buffer.length === 0 && !ended) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      return buffer.shift();
    },
  };
}

/** 購読を反復する。反復を途中で終えると購読を止める */
async function* iterate(
  subscription: Subscription,
  unsubscribe: () => void,
): AsyncGenerator<ReceivedMessage, void, undefined> {
  try {
    for (
      let message = await subscription.next();
      message !== undefined;
      message = await subscription.next()
    ) {
      yield message;
    }
  } finally {
    subscription.end();
    unsubscribe();
  }
}
