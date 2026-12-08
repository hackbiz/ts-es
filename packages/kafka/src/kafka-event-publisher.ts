// 移植元: framework-kafka/src/main/kotlin/com/oghrk/es/messaging/kafka/KafkaEventPublisher.kt
import { type MessageToProduce, Producer } from '@platformatic/kafka';
import type { EventPublisher } from '@ts-es/core';
import { KafkaConfig } from './kafka-config.ts';

/** 送信するレコードを作る。ペイロードはコピーせずに Buffer として参照する */
const toRecord = (
  topic: string,
  key: string,
  payload: Uint8Array,
  headers: Readonly<Record<string, string>> = {},
): MessageToProduce<string, Buffer, string, string> => ({
  topic,
  key,
  value: Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength),
  headers: { ...headers },
});

/**
 * Kafka に公開する EventPublisher を作る
 *
 * ```ts
 * const publisher = createKafkaEventPublisher(KafkaConfig.create({ bootstrapServers: 'kafka:9092' }));
 * const relay = createOutboxRelay({ outboxStore, eventPublisher: publisher });
 * // 終了時
 * await publisher.close();
 * ```
 *
 * - プロデューサーは最初の公開で作る。既定は acks=all・冪等(idempotent)・リトライ 3 回
 * - `publish` / `publishBatch` はブローカーが書き込みを確認したら解決し、失敗は例外で伝える
 */
export function createKafkaEventPublisher(
  config: KafkaConfig = KafkaConfig.development(),
): EventPublisher {
  let producer: Producer<string, Buffer, string, string> | undefined;
  const getProducer = () => {
    producer ??= new Producer(KafkaConfig.toProducerOptions(config));
    return producer;
  };

  return {
    publish: async (topic, key, payload, headers) => {
      await getProducer().send({ messages: [toRecord(topic, key, payload, headers)] });
    },
    publishBatch: async (messages) => {
      if (messages.length === 0) return;
      await getProducer().send({
        messages: messages.map((message) =>
          toRecord(message.topic, message.key, message.payload, message.headers),
        ),
      });
    },
    close: async () => {
      await producer?.close();
    },
  };
}
