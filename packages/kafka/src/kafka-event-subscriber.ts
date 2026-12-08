// 移植元: framework-kafka/src/main/kotlin/com/oghrk/es/messaging/kafka/KafkaEventSubscriber.kt
import {
  Consumer,
  type Message,
  type MessagesStream,
  MessagesStreamModes,
} from '@platformatic/kafka';
import { type EventSubscriber, type ReceivedMessage, receivedMessage } from '@ts-es/core';
import { KafkaConfig } from './kafka-config.ts';

type KafkaMessage = Message<string, Buffer, string, string>;

/** Kafka の 64 ビット整数(オフセットとタイムスタンプ)を number にする。安全な整数の範囲外は例外 */
function toSafeNumber(value: bigint, name: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new Error(`Kafka ${name} is out of the safe integer range: ${value}`);
  }
  return number;
}

function toReceivedMessage(message: KafkaMessage, commit: () => Promise<void>): ReceivedMessage {
  // キーの無いメッセージではデシリアライザが undefined を返す
  const key: string | undefined = message.key;
  return receivedMessage({
    topic: message.topic,
    partition: message.partition,
    offset: toSafeNumber(message.offset, 'offset'),
    ...(key === undefined ? {} : { key }),
    // クライアントのバッファを参照し続けないよう、コピーしたプレーンな Uint8Array にする
    payload: new Uint8Array(message.value),
    headers: Object.fromEntries(message.headers),
    timestamp: toSafeNumber(message.timestamp, 'timestamp'),
    commit,
  });
}

/**
 * Kafka を購読する EventSubscriber を作る
 *
 * ```ts
 * const subscriber = createKafkaEventSubscriber(KafkaConfig.create({ bootstrapServers: 'kafka:9092' }));
 * const consumer = createEventConsumer({ subscriber, config: { groupId: 'notification-service' }, eventSerializer });
 * ```
 *
 * - `subscribe` は反復を始めたときにコンシューマーを作り、グループに参加する。コミット済みオフセットの次から
 *   読み、コミットが無いパーティションは `consumerConfig.fallbackMode`(既定は earliest)から読む
 * - `ReceivedMessage.commit()` はオフセットのコミットが完了したら解決し、失敗は例外で伝える。同じ
 *   パーティションへのコミットはまとめて送る。購読の終了後の `commit()` は例外を投げる
 * - バックプレッシャ: 未読のメッセージが `subscriberBufferCapacity` に達するとフェッチを止め(pause)、
 *   読まれたら再開する(resume)。heartbeat は読み出しと独立して続くため、下流が遅くてもグループから
 *   追放されない
 * - リバランス: `commit()` の要求はすぐにブローカーへ送る(移植元のように次のポーリングまで溜めないため、
 *   剥奪の前に確定させる保留中のコミットが残らない)。グループへの再参加中に要求されたコミットは再参加の後に
 *   送る。剥奪されたパーティションのバッファ済みのメッセージは配信されるが、そのコミットは何もしない
 *   (引き継ぎ先がコミット済みオフセットの次から再配信する)
 * - 反復を途中で終える(`break` など)か `close()` すると、コンシューマーを閉じてグループを抜ける
 */
export function createKafkaEventSubscriber(
  config: KafkaConfig = KafkaConfig.development(),
): EventSubscriber {
  let closed = false;
  const consumers = new Set<Consumer<string, Buffer, string, string>>();

  async function* subscribe(
    topics: readonly string[],
    groupId: string,
  ): AsyncGenerator<ReceivedMessage, void, undefined> {
    if (closed) return;
    const { fallbackMode, ...options } = KafkaConfig.toConsumerOptions(config, groupId);
    const consumer = new Consumer(options);
    consumers.add(consumer);
    let ended = false;
    const commitOf = (message: KafkaMessage) => async () => {
      if (ended) throw new Error('Kafka consumer is closed; offset commit was not performed');
      await message.commit();
    };

    try {
      let stream: MessagesStream<string, Buffer, string, string>;
      try {
        stream = await consumer.consume({
          topics: [...topics],
          mode: MessagesStreamModes.COMMITTED,
          fallbackMode,
          highWaterMark: config.subscriberBufferCapacity,
        });
      } catch (error) {
        // consume の待機中に close された場合は、購読を終えるだけ
        if (closed) return;
        throw error;
      }
      for await (const message of stream) {
        // close の後は、バッファ済みのメッセージを渡さない(コミットしていないため再配信される)
        if (closed) return;
        yield toReceivedMessage(message, commitOf(message));
      }
    } finally {
      ended = true;
      consumers.delete(consumer);
      await consumer.close(true);
    }
  }

  return {
    subscribe,
    close: async () => {
      closed = true;
      // 反復が止まっている(次のメッセージを要求されていない)購読もあるため、ここでコンシューマーを閉じて
      // グループを抜ける。閉じたコンシューマーのストリームは終わり、反復は終了する
      await Promise.all([...consumers].map((consumer) => consumer.close(true)));
    },
  };
}
