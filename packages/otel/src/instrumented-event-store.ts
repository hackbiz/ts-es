// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/InstrumentedEventStore.kt
import { type AppendResult, type EventStore, either, type OptimisticLockError } from '@ts-es/core';
import { durationHistogram, type MetricsOptions } from './metrics-options.ts';

/**
 * メトリクスを記録するイベントストアのデコレータ
 *
 * - `append`: `{prefix}.eventstore.append.duration`(outcome = success / error)、
 *   `{prefix}.events.appended`、`{prefix}.events.appended.batch_size`、
 *   楽観ロックの失敗は `{prefix}.eventstore.optimistic_lock.failures`(いずれも aggregate_type 属性付き)
 * - `findByAggregateId`: `{prefix}.eventstore.load.duration` / `{prefix}.eventstore.load.event_count`
 * - `findAll`: `{prefix}.eventstore.find_all.duration` / `{prefix}.eventstore.find_all.event_count`
 *
 * それ以外のメソッドはそのまま委譲する。
 */
export function createInstrumentedEventStore(
  delegate: EventStore,
  options: MetricsOptions,
): EventStore {
  const { meter, prefix, tags = {} } = options;
  const appendDuration = durationHistogram(meter, `${prefix}.eventstore.append.duration`);
  const optimisticLockFailures = meter.createCounter(
    `${prefix}.eventstore.optimistic_lock.failures`,
  );
  const appended = meter.createCounter(`${prefix}.events.appended`);
  const batchSize = meter.createHistogram(`${prefix}.events.appended.batch_size`);
  const loadDuration = durationHistogram(meter, `${prefix}.eventstore.load.duration`);
  const loadEventCount = meter.createHistogram(`${prefix}.eventstore.load.event_count`);
  const findAllDuration = durationHistogram(meter, `${prefix}.eventstore.find_all.duration`);
  const findAllEventCount = meter.createHistogram(`${prefix}.eventstore.find_all.event_count`);

  return {
    append: async (raise, aggregateId, aggregateType, envelopes, expectedVersion) => {
      const attributes = { ...tags, aggregate_type: aggregateType };
      const stop = appendDuration.start();
      const result = await either<OptimisticLockError, AppendResult>((inner) =>
        delegate.append(inner, aggregateId, aggregateType, envelopes, expectedVersion),
      );
      if (!result.ok) {
        stop({ ...attributes, outcome: 'error' });
        optimisticLockFailures.add(1, attributes);
        return raise(result.error);
      }
      stop({ ...attributes, outcome: 'success' });
      appended.add(envelopes.length, attributes);
      batchSize.record(envelopes.length, attributes);
      return result.value;
    },

    getAggregateVersion: (aggregateId) => delegate.getAggregateVersion(aggregateId),

    findByAggregateId: async (aggregateId, fromVersion) => {
      const stop = loadDuration.start();
      const result = await delegate.findByAggregateId(aggregateId, fromVersion);
      stop(tags);
      loadEventCount.record(result.length, tags);
      return result;
    },

    findAll: async (fromPosition, limit) => {
      const stop = findAllDuration.start();
      const result = await delegate.findAll(fromPosition, limit);
      stop(tags);
      findAllEventCount.record(result.length, tags);
      return result;
    },

    findByAggregateType: (aggregateType, fromPosition, limit) =>
      delegate.findByAggregateType(aggregateType, fromPosition, limit),

    getLatestGlobalPosition: () => delegate.getLatestGlobalPosition(),

    findByAggregateIdUntil: (aggregateId, until) =>
      delegate.findByAggregateIdUntil(aggregateId, until),

    findByAggregateIdUntilVersion: (aggregateId, untilVersion) =>
      delegate.findByAggregateIdUntilVersion(aggregateId, untilVersion),
  };
}
