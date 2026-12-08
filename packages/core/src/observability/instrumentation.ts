// 移植元: framework-jdbc/src/main/kotlin/com/oghrk/es/config/EventSourcingFramework.kt
// (metrics / tracing 設定時にデコレータで包む箇所。移植元は Micrometer / OpenTelemetry を直接参照するが、
//  core と @ts-es/postgres を OpenTelemetry に依存させないため、包む関数の型だけを core に置く)
import type { CommandBusMiddleware } from '../command/command-bus.ts';
import type { OutboxRelay } from '../messaging/outbox/outbox-relay.ts';
import type { ProjectionManager } from '../projection/projection-manager.ts';
import type { EventStore } from '../store/event-store.ts';
import type { SnapshotStore } from '../store/snapshot-store.ts';

/**
 * フレームワークの構成要素を計測(メトリクス・トレーシング)で包むフック
 *
 * `@ts-es/otel` の `otelMetrics` / `otelTracing` が返し、`createEventSourcingFramework` の
 * `metrics` / `tracing` に渡す。フックが無い構成要素は包まない。
 */
export type Instrumentation = {
  /** イベントストアを包む */
  readonly eventStore?: (store: EventStore) => EventStore;
  /** スナップショットストアを包む */
  readonly snapshotStore?: (store: SnapshotStore) => SnapshotStore;
  /** Outbox Relay を包む */
  readonly outboxRelay?: (relay: OutboxRelay) => OutboxRelay;
  /** コマンドバスに適用するミドルウェア */
  readonly commandBusMiddleware?: CommandBusMiddleware;
  /** ProjectionManager の計測を登録する(`eventStore` は計測で包んだもの) */
  readonly projectionManager?: (manager: ProjectionManager, eventStore: EventStore) => void;
};
