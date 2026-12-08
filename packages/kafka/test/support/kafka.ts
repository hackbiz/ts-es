// Testcontainers で Kafka(KRaft)を起動するテスト用ヘルパー
import { KafkaContainer, type StartedKafkaContainer } from '@testcontainers/kafka';
import { getContainerRuntimeClient } from 'testcontainers';
import { afterAll, beforeAll } from 'vitest';
import { KafkaConfig } from '../../src/index.ts';

/** KafkaContainer がホスト向けに公開するリスナーのポート */
const KAFKA_PORT = 9093;

/**
 * テストファイル単位で Kafka コンテナを起動する
 *
 * 返すオブジェクトのプロパティとメソッドは beforeAll の後で使える。
 */
export function useKafka(): {
  /** 起動した Kafka を指す設定 */
  readonly config: KafkaConfig;
  /** コンテナを一時停止する(ブローカーが応答しなくなる。接続は切れない) */
  pause(): Promise<void>;
  /** 一時停止したコンテナを再開する */
  unpause(): Promise<void>;
} {
  let container: StartedKafkaContainer | undefined;

  beforeAll(async () => {
    container = await new KafkaContainer('confluentinc/cp-kafka:8.4.1').withKraft().start();
  }, 180_000);

  afterAll(async () => {
    await container?.stop();
  });

  const started = () => {
    if (container === undefined) throw new Error('Kafka コンテナが起動していません');
    return container;
  };

  const docker = async () =>
    (await getContainerRuntimeClient()).container.getById(started().getId());

  return {
    get config() {
      const kafka = started();
      return KafkaConfig.create({
        bootstrapServers: `${kafka.getHost()}:${kafka.getMappedPort(KAFKA_PORT)}`,
      });
    },
    pause: async () => {
      await (await docker()).pause();
    },
    unpause: async () => {
      await (await docker()).unpause();
    },
  };
}
