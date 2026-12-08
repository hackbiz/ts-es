// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/RecordingEventPublisher.kt
import type { EventPublisher, PublishMessage } from '@ts-es/core';

/** publish されたメッセージを記録する EventPublisher(テスト用) */
export function createRecordingEventPublisher(): EventPublisher & {
  /** これまでに publish されたメッセージ(publish 順) */
  readonly published: readonly PublishMessage[];
} {
  const published: PublishMessage[] = [];
  return {
    get published() {
      return [...published];
    },
    publish: async (topic, key, payload, headers) => {
      published.push({ topic, key, payload, ...(headers !== undefined && { headers }) });
    },
    publishBatch: async (messages) => {
      published.push(...messages);
    },
    close: async () => {},
  };
}
