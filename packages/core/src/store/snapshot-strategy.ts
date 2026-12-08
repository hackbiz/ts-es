// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/store/SnapshotStrategy.kt

/**
 * スナップショット取得戦略
 *
 * 集約の保存時に、スナップショットのリクエストを記録するかどうかを判定する。
 *
 * @typeParam A 集約の型
 */
export interface SnapshotStrategy<A = unknown> {
  shouldTakeSnapshot(context: {
    /** 集約の定義の `type` */
    readonly aggregateType: string;
    /** 保存後の集約 */
    readonly aggregate: A;
    /** 保存後の集約のバージョン */
    readonly currentVersion: number;
    /** スナップショット以降のイベント数(スナップショットが無ければ currentVersion) */
    readonly eventsSinceSnapshot: number;
  }): boolean;
}

/** {@link eventCountSnapshotStrategy} の設定 */
export type SnapshotConfig = {
  /** スナップショット機能の有効/無効(既定は true) */
  readonly enabled?: boolean;
  /** イベント数の閾値(既定は 100) */
  readonly eventCountThreshold?: number;
  /** 集約タイプ別の閾値 */
  readonly aggregateTypeOverrides?: Readonly<Record<string, number>>;
};

/**
 * スナップショット以降のイベント数が閾値以上になったらスナップショットを取る戦略
 *
 * ```ts
 * eventCountSnapshotStrategy({ eventCountThreshold: 100, aggregateTypeOverrides: { Order: 20 } });
 * ```
 */
export function eventCountSnapshotStrategy(config: SnapshotConfig = {}): SnapshotStrategy {
  const { enabled = true, eventCountThreshold = 100, aggregateTypeOverrides = {} } = config;
  const overrides = new Map(Object.entries(aggregateTypeOverrides));
  return {
    shouldTakeSnapshot: ({ aggregateType, eventsSinceSnapshot }) =>
      enabled && eventsSinceSnapshot >= (overrides.get(aggregateType) ?? eventCountThreshold),
  };
}

/** 常にスナップショットを取る戦略(テスト用) */
export const alwaysSnapshotStrategy: SnapshotStrategy = { shouldTakeSnapshot: () => true };

/** スナップショットを取らない戦略 */
export const neverSnapshotStrategy: SnapshotStrategy = { shouldTakeSnapshot: () => false };
