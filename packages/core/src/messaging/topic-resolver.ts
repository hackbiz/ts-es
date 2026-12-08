// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/messaging/TopicResolver.kt
import type { EventEnvelope } from '../event/envelope.ts';

/** イベントの送信先トピックとパーティションキーを決める */
export interface TopicResolver {
  /** イベントの送信先トピック */
  resolve(envelope: EventEnvelope): string;
  /** イベントのパーティションキー */
  resolvePartitionKey(envelope: EventEnvelope): string;
}

/** パーティションキーは集約ID(同じ集約のイベントの順序を保つ) */
const byAggregateId = (envelope: EventEnvelope) => envelope.aggregateId;

/**
 * 集約タイプからトピックを決める(例: `User` 集約 → `events.user`)
 *
 * @param options.prefix トピックのプレフィックス(既定は `events`)
 * @param options.topicOverrides 小文字にした集約タイプごとのトピックの上書き
 */
export function createAggregateTypeTopicResolver(
  options: {
    readonly prefix?: string;
    readonly topicOverrides?: Readonly<Record<string, string>>;
  } = {},
): TopicResolver {
  const { prefix = 'events', topicOverrides = {} } = options;
  return {
    resolve: (envelope) => {
      const aggregateType = envelope.aggregateType.toLowerCase();
      return topicOverrides[aggregateType] ?? `${prefix}.${aggregateType}`;
    },
    resolvePartitionKey: byAggregateId,
  };
}

/**
 * イベントタイプからトピックを決める(例: `UserRegistered` → `events.user-registered`)
 *
 * @param options.prefix トピックのプレフィックス(既定は `events`)
 */
export function createEventTypeTopicResolver(
  options: { readonly prefix?: string } = {},
): TopicResolver {
  const { prefix = 'events' } = options;
  return {
    resolve: (envelope) => {
      const eventType = envelope.payload.type.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
      return `${prefix}.${eventType}`;
    },
    resolvePartitionKey: byAggregateId,
  };
}

/** すべてのイベントを1つのトピックに送る(既定は `domain-events`) */
export function createSingleTopicResolver(topic = 'domain-events'): TopicResolver {
  return { resolve: () => topic, resolvePartitionKey: byAggregateId };
}
