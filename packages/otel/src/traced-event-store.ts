// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/tracing/TracedEventStore.kt
import type { EventStore } from '@ts-es/core';
import type { TracingHelper } from './tracing-helper.ts';

/** findAll の limit の既定値(EventStore の既定と同じ) */
const DEFAULT_FIND_ALL_LIMIT = 1000;

/**
 * スパンを記録するイベントストアのデコレータ
 *
 * - `EventStore.append`: aggregate_id / aggregate_type / event_count / expected_version と、
 *   最初のイベントの correlation_id / causation_id
 * - `EventStore.findByAggregateId`: aggregate_id / from_version / event_count
 * - `EventStore.findAll`: from_position / limit / event_count
 *
 * それ以外のメソッドはそのまま委譲する。
 */
export function createTracedEventStore(delegate: EventStore, tracing: TracingHelper): EventStore {
  return {
    append: (raise, aggregateId, aggregateType, envelopes, expectedVersion) =>
      tracing.withRaiseSpan(
        raise,
        'EventStore.append',
        {
          attributes: {
            aggregate_id: aggregateId,
            aggregate_type: aggregateType,
            event_count: envelopes.length,
            expected_version: expectedVersion,
          },
        },
        (inner, span) => {
          // 最初のイベントの correlationId をスパンに記録する
          const first = envelopes[0];
          if (first !== undefined) tracing.linkCorrelationId(first.metadata, span);
          return delegate.append(inner, aggregateId, aggregateType, envelopes, expectedVersion);
        },
      ),

    getAggregateVersion: (aggregateId) => delegate.getAggregateVersion(aggregateId),

    findByAggregateId: (aggregateId, fromVersion = 0) =>
      tracing.withSpan(
        'EventStore.findByAggregateId',
        { attributes: { aggregate_id: aggregateId, from_version: fromVersion } },
        async (span) => {
          const result = await delegate.findByAggregateId(aggregateId, fromVersion);
          span.setAttribute('event_count', result.length);
          return result;
        },
      ),

    findAll: (fromPosition = 0, limit = DEFAULT_FIND_ALL_LIMIT) =>
      tracing.withSpan(
        'EventStore.findAll',
        { attributes: { from_position: fromPosition, limit } },
        async (span) => {
          const result = await delegate.findAll(fromPosition, limit);
          span.setAttribute('event_count', result.length);
          return result;
        },
      ),

    findByAggregateType: (aggregateType, fromPosition, limit) =>
      delegate.findByAggregateType(aggregateType, fromPosition, limit),

    getLatestGlobalPosition: () => delegate.getLatestGlobalPosition(),

    findByAggregateIdUntil: (aggregateId, until) =>
      delegate.findByAggregateIdUntil(aggregateId, until),

    findByAggregateIdUntilVersion: (aggregateId, untilVersion) =>
      delegate.findByAggregateIdUntilVersion(aggregateId, untilVersion),
  };
}
