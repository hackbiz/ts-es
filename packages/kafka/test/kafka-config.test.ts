// 移植元: framework-kafka/src/test/kotlin/com/oghrk/es/messaging/kafka/KafkaConfigTest.kt
//
// 移植元は Java クライアントの Properties(文字列のキーと値)を検証する。TS 版はクライアント
// (@platformatic/kafka)のオプションのオブジェクトに対応する値を検証する
import { stringDeserializer, stringSerializer } from '@platformatic/kafka';
import { describe, expect, it } from 'vitest';
import { KafkaConfig } from '../src/index.ts';

describe('KafkaConfig', () => {
  describe('create', () => {
    it('省略したフィールドに既定値を補う', () => {
      expect(KafkaConfig.create()).toEqual({
        bootstrapServers: 'localhost:29092',
        producerConfig: {},
        consumerConfig: {},
        subscriberBufferCapacity: 256,
      });
    });

    it('subscriberBufferCapacity が 1 未満なら例外を投げる', () => {
      expect(() => KafkaConfig.create({ subscriberBufferCapacity: 0 })).toThrow(
        'subscriberBufferCapacity must be >= 1',
      );
      expect(KafkaConfig.create({ subscriberBufferCapacity: 1 }).subscriberBufferCapacity).toBe(1);
    });
  });

  describe('toProducerOptions', () => {
    it('プロデューサー用の標準設定を生成する', () => {
      const options = KafkaConfig.toProducerOptions(
        KafkaConfig.create({ bootstrapServers: 'broker:9092' }),
      );

      expect(options.bootstrapBrokers).toEqual(['broker:9092']);
      expect(options.serializers?.key).toBe(stringSerializer);
      // 値はバイト列のまま送る(移植元の ByteArraySerializer)
      expect(options.serializers?.value).toBeUndefined();
      expect(options.serializers?.headerKey).toBe(stringSerializer);
      expect(options.serializers?.headerValue).toBe(stringSerializer);
      expect(options.acks).toBe(-1); // acks=all
      expect(options.retries).toBe(3);
      expect(options.idempotent).toBe(true);
      // Java クライアントと同じく、存在しないトピックはブローカーに作らせる
      expect(options.autocreateTopics).toBe(true);
    });

    it('カンマ区切りの bootstrapServers をブローカーの一覧にする', () => {
      const options = KafkaConfig.toProducerOptions(
        KafkaConfig.create({ bootstrapServers: 'broker-1:9092, broker-2:9092' }),
      );

      expect(options.bootstrapBrokers).toEqual(['broker-1:9092', 'broker-2:9092']);
    });

    it('producerConfig で既定値を上書き・追加できる', () => {
      const options = KafkaConfig.toProducerOptions(
        KafkaConfig.create({ producerConfig: { acks: 1, linger: 5 } }),
      );

      expect(options.acks).toBe(1); // 既定の -1(all)を上書き
      expect(options.linger).toBe(5); // 追加
    });
  });

  describe('toConsumerOptions', () => {
    it('コンシューマー用の標準設定を生成する', () => {
      const options = KafkaConfig.toConsumerOptions(
        KafkaConfig.create({ bootstrapServers: 'broker:9092' }),
        'my-group',
      );

      expect(options.bootstrapBrokers).toEqual(['broker:9092']);
      expect(options.deserializers?.key).toBe(stringDeserializer);
      expect(options.deserializers?.value).toBeUndefined();
      expect(options.deserializers?.headerKey).toBe(stringDeserializer);
      expect(options.deserializers?.headerValue).toBe(stringDeserializer);
      expect(options.groupId).toBe('my-group');
      expect(options.fallbackMode).toBe('earliest'); // auto.offset.reset=earliest
      expect(options.autocommit).toBe(false); // enable.auto.commit=false
      expect(options.autocreateTopics).toBe(true);
    });

    it('consumerConfig で既定値を上書きできる', () => {
      const options = KafkaConfig.toConsumerOptions(
        KafkaConfig.create({ consumerConfig: { autocommit: true, fallbackMode: 'latest' } }),
        'g',
      );

      expect(options.autocommit).toBe(true);
      expect(options.fallbackMode).toBe('latest');
    });
  });

  describe('ファクトリ', () => {
    it('development は localhost:29092 を指す', () => {
      expect(KafkaConfig.development().bootstrapServers).toBe('localhost:29092');
    });

    it('dockerCompose は kafka:9092 を指す', () => {
      expect(KafkaConfig.dockerCompose().bootstrapServers).toBe('kafka:9092');
    });

    it('dlqTopicFor は <topic>.dlq を返す(DlqConfig.topicResolver の既定と同じ)', () => {
      expect(KafkaConfig.dlqTopicFor('events.order')).toBe('events.order.dlq');
    });
  });
});
