// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/InstrumentedSnapshotStore.kt
import type { SnapshotStore } from '@ts-es/core';
import type { MetricsOptions } from './metrics-options.ts';

/**
 * メトリクスを記録するスナップショットストアのデコレータ
 *
 * - `save`: `{prefix}.snapshot.created`
 * - `load`: 見つかれば `{prefix}.snapshot.hit`、無ければ `{prefix}.snapshot.miss`
 *
 * いずれも aggregate_type 属性付き。それ以外のメソッドはそのまま委譲する。
 */
export function createInstrumentedSnapshotStore(
  delegate: SnapshotStore,
  options: MetricsOptions,
): SnapshotStore {
  const { meter, prefix, tags = {} } = options;
  const created = meter.createCounter(`${prefix}.snapshot.created`);
  const hit = meter.createCounter(`${prefix}.snapshot.hit`);
  const miss = meter.createCounter(`${prefix}.snapshot.miss`);

  return {
    save: async (snapshot) => {
      await delegate.save(snapshot);
      created.add(1, { ...tags, aggregate_type: snapshot.aggregateType });
    },
    load: async (aggregateId, aggregateType) => {
      const result = await delegate.load(aggregateId, aggregateType);
      (result !== undefined ? hit : miss).add(1, { ...tags, aggregate_type: aggregateType });
      return result;
    },
    loadVersion: (aggregateId, aggregateType) => delegate.loadVersion(aggregateId, aggregateType),
    delete: (aggregateId, aggregateType) => delegate.delete(aggregateId, aggregateType),
    deleteOlderThan: (olderThan) => delegate.deleteOlderThan(olderThan),
  };
}
