// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/SnapshotStrategyTest.kt
//
// 移植元の SnapshotConfig.DEFAULT / DISABLED / getThreshold は公開しないため、
// eventCountSnapshotStrategy の設定の既定値と閾値の選択として振る舞いで検証する
import { describe, expect, it } from 'vitest';
import { type Counter, CounterId } from '../../../testing/fixtures/counter.ts';
import {
  alwaysSnapshotStrategy,
  eventCountSnapshotStrategy,
  neverSnapshotStrategy,
  type SnapshotStrategy,
} from '../../src/index.ts';

const counter = (version: number): Counter => ({
  id: CounterId.generate(),
  value: version,
  version,
});

const shouldTakeSnapshot = (
  strategy: SnapshotStrategy,
  currentVersion: number,
  eventsSinceSnapshot: number,
  aggregateType = 'Counter',
) =>
  strategy.shouldTakeSnapshot({
    aggregateType,
    aggregate: counter(currentVersion),
    currentVersion,
    eventsSinceSnapshot,
  });

describe('eventCountSnapshotStrategy', () => {
  describe('閾値超過時', () => {
    it('eventsSinceSnapshot >= threshold で true', () => {
      const strategy = eventCountSnapshotStrategy({ enabled: true, eventCountThreshold: 10 });

      expect(shouldTakeSnapshot(strategy, 15, 10)).toBe(true);
      expect(shouldTakeSnapshot(strategy, 20, 15)).toBe(true);
    });
  });

  describe('閾値未満時', () => {
    it('eventsSinceSnapshot < threshold で false', () => {
      const strategy = eventCountSnapshotStrategy({ enabled: true, eventCountThreshold: 10 });

      expect(shouldTakeSnapshot(strategy, 5, 5)).toBe(false);
      expect(shouldTakeSnapshot(strategy, 9, 9)).toBe(false);
    });
  });

  describe('集約タイプ別閾値', () => {
    it('aggregateTypeOverrides で指定した閾値が使用される', () => {
      const strategy = eventCountSnapshotStrategy({
        enabled: true,
        eventCountThreshold: 100,
        aggregateTypeOverrides: { Counter: 5, Order: 20 },
      });

      // Counter は閾値 5 が適用される
      expect(shouldTakeSnapshot(strategy, 5, 5)).toBe(true);
      expect(shouldTakeSnapshot(strategy, 4, 4)).toBe(false);
    });

    it('オーバーライドがない場合はデフォルト閾値が使用される', () => {
      const strategy = eventCountSnapshotStrategy({
        enabled: true,
        eventCountThreshold: 100,
        aggregateTypeOverrides: { Order: 20 },
      });

      expect(shouldTakeSnapshot(strategy, 99, 99, 'Counter')).toBe(false);
      expect(shouldTakeSnapshot(strategy, 100, 100, 'Counter')).toBe(true);
      expect(shouldTakeSnapshot(strategy, 20, 20, 'Order')).toBe(true);
    });

    it('Object のプロトタイプのプロパティ名をオーバーライドと取り違えない', () => {
      const strategy = eventCountSnapshotStrategy({ eventCountThreshold: 10 });

      expect(shouldTakeSnapshot(strategy, 9, 9, 'constructor')).toBe(false);
      expect(shouldTakeSnapshot(strategy, 10, 10, 'constructor')).toBe(true);
    });
  });

  describe('無効時', () => {
    it('enabled: false で常に false', () => {
      const strategy = eventCountSnapshotStrategy({ enabled: false, eventCountThreshold: 1 });

      expect(shouldTakeSnapshot(strategy, 100, 100)).toBe(false);
    });
  });

  describe('既定の設定', () => {
    it('有効で、閾値は 100、オーバーライドなし', () => {
      const strategy = eventCountSnapshotStrategy();

      expect(shouldTakeSnapshot(strategy, 99, 99)).toBe(false);
      expect(shouldTakeSnapshot(strategy, 100, 100)).toBe(true);
    });
  });
});

describe('alwaysSnapshotStrategy', () => {
  it('常に true', () => {
    expect(shouldTakeSnapshot(alwaysSnapshotStrategy, 1, 0)).toBe(true);
    expect(shouldTakeSnapshot(alwaysSnapshotStrategy, 1, 1)).toBe(true);
    expect(shouldTakeSnapshot(alwaysSnapshotStrategy, 100, 100)).toBe(true);
  });
});

describe('neverSnapshotStrategy', () => {
  it('常に false', () => {
    expect(shouldTakeSnapshot(neverSnapshotStrategy, 1, 0)).toBe(false);
    expect(shouldTakeSnapshot(neverSnapshotStrategy, 1000, 1000)).toBe(false);
  });
});
