// 移植元: framework-kafka/src/main/kotlin/com/oghrk/es/messaging/kafka/KafkaConfig.kt
import {
  type ConsumerOptions,
  MessagesStreamFallbackModes,
  type MessagesStreamFallbackModeValue,
  ProduceAcks,
  type ProducerOptions,
  stringDeserializer,
  stringSerializer,
} from '@platformatic/kafka';

/** プロデューサーのオプション。キーとヘッダーは文字列、値はバイト列 */
export type KafkaProducerOptions = ProducerOptions<string, Buffer, string, string>;

/**
 * コンシューマーのオプション。キーとヘッダーは文字列、値はバイト列
 *
 * `fallbackMode` はコミット済みオフセットが無いパーティションの読み始めの位置
 * (Java クライアントの `auto.offset.reset`)。
 */
export type KafkaConsumerOptions = ConsumerOptions<string, Buffer, string, string> & {
  readonly fallbackMode: MessagesStreamFallbackModeValue;
};

/** Kafka の設定 */
export type KafkaConfig = {
  /** ブートストラップサーバー(カンマ区切りで複数指定できる) */
  readonly bootstrapServers: string;
  /** プロデューサーのオプションの上書き・追加 */
  readonly producerConfig: Readonly<Partial<KafkaProducerOptions>>;
  /** コンシューマーのオプションの上書き・追加 */
  readonly consumerConfig: Readonly<Partial<KafkaConsumerOptions>>;
  /**
   * EventSubscriber の下流バッファ容量(メッセージ数)
   *
   * バッファが満杯の間はブローカーからのフェッチを止め、読まれたら再開する。heartbeat は読み出しと
   * 独立して続くため、下流が遅くてもグループから追放されない。
   */
  readonly subscriberBufferCapacity: number;
};

const DEVELOPMENT_BOOTSTRAP_SERVERS = 'localhost:29092';

const bootstrapBrokers = (config: KafkaConfig): string[] =>
  config.bootstrapServers.split(',').map((server) => server.trim());

/** KafkaConfig の作成と、クライアントのオプションへの変換 */
export const KafkaConfig = {
  /**
   * 設定を作る。省略したフィールドには既定値を補う
   *
   * @throws subscriberBufferCapacity が 1 未満の場合
   */
  create(init: Partial<KafkaConfig> = {}): KafkaConfig {
    const config: KafkaConfig = {
      bootstrapServers: DEVELOPMENT_BOOTSTRAP_SERVERS,
      producerConfig: {},
      consumerConfig: {},
      subscriberBufferCapacity: 256,
      ...init,
    };
    if (config.subscriberBufferCapacity < 1) {
      throw new Error('subscriberBufferCapacity must be >= 1');
    }
    return config;
  },

  /** 開発環境向けの既定の設定 */
  development(): KafkaConfig {
    return KafkaConfig.create({ bootstrapServers: DEVELOPMENT_BOOTSTRAP_SERVERS });
  },

  /** Docker Compose 内での設定 */
  dockerCompose(): KafkaConfig {
    return KafkaConfig.create({ bootstrapServers: 'kafka:9092' });
  },

  /**
   * トピック名から DLQ トピック名を導出する既定の命名規約(`<topic>.dlq`)
   *
   * `DlqConfig.topicResolver` の既定と同じ。トピックを事前に作成する運用
   * (auto.create.topics.enable=false)で、トピック名を揃えるのに使う。
   */
  dlqTopicFor(topic: string): string {
    return `${topic}.dlq`;
  },

  /** プロデューサーのオプションを作る。`producerConfig` が既定値より優先される */
  toProducerOptions(config: KafkaConfig): KafkaProducerOptions {
    return {
      clientId: 'ts-es-producer',
      bootstrapBrokers: bootstrapBrokers(config),
      serializers: {
        key: stringSerializer,
        headerKey: stringSerializer,
        headerValue: stringSerializer,
      },
      acks: ProduceAcks.ALL,
      retries: 3,
      idempotent: true,
      // Java クライアントと同じく、存在しないトピックはブローカーに作らせる
      autocreateTopics: true,
      ...config.producerConfig,
    };
  },

  /** コンシューマーのオプションを作る。`consumerConfig` が既定値より優先される */
  toConsumerOptions(config: KafkaConfig, groupId: string): KafkaConsumerOptions {
    return {
      clientId: 'ts-es-consumer',
      bootstrapBrokers: bootstrapBrokers(config),
      deserializers: {
        key: stringDeserializer,
        headerKey: stringDeserializer,
        headerValue: stringDeserializer,
      },
      groupId,
      fallbackMode: MessagesStreamFallbackModes.EARLIEST,
      // オフセットは EventSubscriber の利用者が commit() で明示的にコミットする
      autocommit: false,
      autocreateTopics: true,
      ...config.consumerConfig,
    };
  },
};
