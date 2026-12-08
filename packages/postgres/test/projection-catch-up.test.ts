// ProjectionManager のキャッチアップが、並行する append の最中でもイベントを取りこぼさないことを検証する
//
// 移植元の ProjectionManager はギャップ検出を持たず、PostgresEventStore がグローバルポジションの採番を
// コミットまで直列化する(ポジションの小さいイベントが後からコミットされることがない)ことで
// 取りこぼしを防いでいる。その前提を実際の PostgreSQL で確かめる(issue #7 のコメントを参照)。
import {
  createProjectionManager,
  defineStoredEventProjector,
  either,
  eventEnvelope,
} from '@ts-es/core';
import { createInMemoryProjectionCheckpoint, dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { CounterId, counterEventSerializer } from '../../testing/fixtures/counter.ts';
import { usePostgres } from '../../testing/fixtures/postgres.ts';
import { createPostgresDatabase, createPostgresEventStore } from '../src/index.ts';

const AGGREGATES = 10;
const EVENTS_PER_AGGREGATE = 10;

describe.runIf(await dockerTestsEnabled())('ProjectionManager + PostgresEventStore', () => {
  const postgres = usePostgres({ truncate: ['events', 'event_global_sequence'] });

  it('並行 append 中に catchUp を繰り返しても、全イベントをポジション順に一度ずつ投影する', async () => {
    const eventStore = createPostgresEventStore(
      createPostgresDatabase(postgres.pool),
      counterEventSerializer,
    );
    const projected: number[] = [];
    const manager = createProjectionManager({
      eventStore,
      checkpoint: createInMemoryProjectionCheckpoint(),
      projectors: [
        defineStoredEventProjector({
          projectorId: 'positions',
          handledEventTypes: [],
          canHandle: () => true,
          project: async (event) => {
            projected.push(event.globalPosition);
          },
        }),
      ],
      config: { batchSize: 7 },
    });

    const appendAll = async (counterId: CounterId) => {
      for (let version = 0; version < EVENTS_PER_AGGREGATE; version++) {
        const result = await either((raise) =>
          eventStore.append(
            raise,
            counterId,
            'Counter',
            [
              eventEnvelope({
                payload:
                  version === 0
                    ? { type: 'CounterCreated', counterId, initialValue: 0 }
                    : { type: 'CounterIncremented', counterId, amount: 1 },
                aggregateId: counterId,
                aggregateType: 'Counter',
              }),
            ],
            version,
          ),
        );
        if (!result.ok) throw new Error(`保存に失敗しました: ${JSON.stringify(result.error)}`);
      }
    };
    let appending = true;
    const writers = Promise.all(
      Array.from({ length: AGGREGATES }, () => appendAll(CounterId.generate())),
    ).finally(() => {
      appending = false;
    });
    let rounds = 0;
    while (appending) {
      await manager.catchUp('positions');
      rounds++;
    }
    await writers;
    await manager.catchUp('positions');

    // append の最中に複数回キャッチアップしている(並行性が検証できている)
    expect(rounds).toBeGreaterThan(1);
    const total = AGGREGATES * EVENTS_PER_AGGREGATE;
    expect(projected).toEqual(Array.from({ length: total }, (_, index) => index + 1));
  });
});
