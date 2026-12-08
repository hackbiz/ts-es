// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/observability/metrics/ProjectionMetricsTest.kt
//
// 「GC 後にゲージ値が失われない」テストは Micrometer の弱参照に固有のため移植しない
// (OpenTelemetry のコールバックは MeterProvider が強参照で保持する)
import {
  createProjectionManager,
  defineStoredEventProjector,
  type EventStore,
  either,
  eventEnvelope,
  type ProjectionCheckpoint,
} from '@ts-es/core';
import { createInMemoryEventStore, createInMemoryProjectionCheckpoint } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  CounterId,
  counterEventSerializer,
  createCounter,
} from '../../testing/fixtures/counter.ts';
import { registerProjectionMetrics } from '../src/index.ts';
import { createTestMetrics } from './support/otel.ts';

const prefix = 'es';

const seedEvents = async (eventStore: EventStore, count: number) => {
  for (let i = 0; i < count; i++) {
    const counterId = CounterId.generate();
    const envelopes = createCounter(counterId, i).events.map((payload) =>
      eventEnvelope({ payload, aggregateId: counterId, aggregateType: 'Counter' }),
    );
    await either((raise) => eventStore.append(raise, counterId, 'Counter', envelopes, 0));
  }
};

/** getAllCheckpoints の呼び出し回数を数えるチェックポイント(移植元の CountingProjectionCheckpoint) */
const countingCheckpoint = (): ProjectionCheckpoint & {
  readonly getAllCheckpointsCalls: number;
} => {
  const delegate = createInMemoryProjectionCheckpoint();
  let calls = 0;
  return {
    getLastProcessedPosition: (projectorId) => delegate.getLastProcessedPosition(projectorId),
    saveCheckpoint: (projectorId, position) => delegate.saveCheckpoint(projectorId, position),
    deleteCheckpoint: (projectorId) => delegate.deleteCheckpoint(projectorId),
    getAllCheckpoints: () => {
      calls++;
      return delegate.getAllCheckpoints();
    },
    get getAllCheckpointsCalls() {
      return calls;
    },
  };
};

const setup = async (options: { readonly events: number; readonly position: number }) => {
  const { meterProvider, metrics } = createTestMetrics();
  const eventStore = createInMemoryEventStore(counterEventSerializer);
  const checkpoint = countingCheckpoint();
  await seedEvents(eventStore, options.events);
  await checkpoint.saveCheckpoint('p', options.position);
  const projectionManager = createProjectionManager({
    eventStore,
    checkpoint,
    projectors: [
      defineStoredEventProjector({
        projectorId: 'p',
        handledEventTypes: [],
        project: async () => {},
      }),
    ],
  });
  return {
    meter: meterProvider.getMeter('test'),
    metrics,
    eventStore,
    checkpoint,
    projectionManager,
  };
};

describe('ProjectionMetrics', () => {
  it('positionとlagのガウジが登録される', async () => {
    const { meter, metrics, eventStore, projectionManager } = await setup({
      events: 5,
      position: 2,
    });

    registerProjectionMetrics(projectionManager, eventStore, { meter, prefix });

    expect(await metrics.gauge(`${prefix}.projection.position`, { projector: 'p' })).toBe(2);
    expect(await metrics.gauge(`${prefix}.projection.lag`, { projector: 'p' })).toBe(3);
  });

  it('共通タグがガウジに付与される', async () => {
    const { meter, metrics, eventStore, projectionManager } = await setup({
      events: 1,
      position: 1,
    });

    registerProjectionMetrics(projectionManager, eventStore, {
      meter,
      prefix,
      tags: { app: 'myapp' },
    });

    expect(
      await metrics.gauge(`${prefix}.projection.position`, { projector: 'p', app: 'myapp' }),
    ).toBe(1);
  });

  it('TTL内の連続スクレイプではチェックポイントを再フェッチしない', async () => {
    const { meter, metrics, eventStore, checkpoint, projectionManager } = await setup({
      events: 3,
      position: 1,
    });

    registerProjectionMetrics(projectionManager, eventStore, { meter, prefix });

    // 初回スクレイプでスナップショットが作られる
    await metrics.gauge(`${prefix}.projection.position`, { projector: 'p' });
    const callsAfterFirstScrape = checkpoint.getAllCheckpointsCalls;

    // TTL内の連続スクレイプではフェッチ回数が増えない
    for (let i = 0; i < 10; i++) {
      await metrics.gauge(`${prefix}.projection.position`, { projector: 'p' });
      await metrics.gauge(`${prefix}.projection.lag`, { projector: 'p' });
    }
    expect(checkpoint.getAllCheckpointsCalls).toBe(callsAfterFirstScrape);
  });

  it('TTL経過後は再フェッチして最新値を返す', async () => {
    const { meter, metrics, eventStore, checkpoint, projectionManager } = await setup({
      events: 3,
      position: 1,
    });

    registerProjectionMetrics(projectionManager, eventStore, { meter, prefix, snapshotTtl: 50 });

    expect(await metrics.gauge(`${prefix}.projection.position`, { projector: 'p' })).toBe(1);

    await checkpoint.saveCheckpoint('p', 3);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(await metrics.gauge(`${prefix}.projection.position`, { projector: 'p' })).toBe(3);
    expect(await metrics.gauge(`${prefix}.projection.lag`, { projector: 'p' })).toBe(0);
  });
});
