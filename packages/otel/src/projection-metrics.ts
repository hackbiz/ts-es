// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/ProjectionMetrics.kt
import type { EventStore, ProjectionManager } from '@ts-es/core';
import type { MetricsOptions } from './metrics-options.ts';

/** 収集時点のチェックポイントと最新ポジション */
type Snapshot = {
  readonly positions: ReadonlyMap<string, number>;
  readonly latestPosition: number;
};

/**
 * Projection のポジションと遅延のゲージを登録する
 *
 * - `{prefix}.projection.position`: Projector のチェックポイント
 * - `{prefix}.projection.lag`: 最新のグローバルポジションとチェックポイントの差(0 以上)
 *
 * いずれも projector 属性付きで、収集のたびに Projector ごとに観測する。収集ごとの読み取りを
 * 抑えるため、チェックポイントと最新ポジションは `snapshotTtl` の間キャッシュする。
 *
 * @param options.snapshotTtl キャッシュの有効期間(ミリ秒。既定は 10000)
 */
export function registerProjectionMetrics(
  projectionManager: ProjectionManager,
  eventStore: EventStore,
  options: MetricsOptions & { readonly snapshotTtl?: number },
): void {
  const { meter, prefix, tags = {}, snapshotTtl = 10_000 } = options;
  const position = meter.createObservableGauge(`${prefix}.projection.position`);
  const lag = meter.createObservableGauge(`${prefix}.projection.lag`);

  let cached: { readonly snapshot: Promise<Snapshot>; readonly fetchedAt: number } | undefined;

  const refresh = async (): Promise<Snapshot> => {
    const [statuses, latestPosition] = await Promise.all([
      projectionManager.getProjectionStatus(),
      eventStore.getLatestGlobalPosition(),
    ]);
    return {
      positions: new Map(statuses.map((status) => [status.projectorId, status.lastPosition])),
      latestPosition,
    };
  };

  // 取得中の Promise もキャッシュし、同時の収集で読み取りが重ならないようにする
  const currentSnapshot = (): Promise<Snapshot> => {
    const now = performance.now();
    if (cached === undefined || now - cached.fetchedAt >= snapshotTtl) {
      const entry = { snapshot: refresh(), fetchedAt: now };
      cached = entry;
      // 取得に失敗したら次の収集で取り直す(失敗は収集の呼び出し元に伝わる)
      entry.snapshot.catch(() => {
        if (cached === entry) cached = undefined;
      });
    }
    return cached.snapshot;
  };

  meter.addBatchObservableCallback(
    async (result) => {
      const snapshot = await currentSnapshot();
      for (const [projectorId, current] of snapshot.positions) {
        const attributes = { ...tags, projector: projectorId };
        result.observe(position, current, attributes);
        result.observe(lag, Math.max(snapshot.latestPosition - current, 0), attributes);
      }
    },
    [position, lag],
  );
}
