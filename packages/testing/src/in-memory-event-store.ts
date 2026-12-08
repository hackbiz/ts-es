// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/InMemoryEventStore.kt
// (移植元の upcasterChain 引数は移植しない。createVersionedEventSerializer で包んだシリアライザを
// 渡せば、同じ schemaVersion が記録される)
import type { EventSerializer, EventStore, StoredEvent } from '@ts-es/core';

/** インメモリの EventStore(テスト用) */
export function createInMemoryEventStore(serializer: EventSerializer): EventStore {
  const streams = new Map<string, StoredEvent[]>();
  let globalPosition = 0;

  const streamOf = (aggregateId: string): readonly StoredEvent[] => streams.get(aggregateId) ?? [];
  const allEvents = () => [...streams.values()].flat().sort(byGlobalPosition);

  return {
    // append の本体は同期的に実行されるため、他の append と交互に実行されることはない
    append: async (raise, aggregateId, aggregateType, envelopes, expectedVersion) => {
      const stream = streamOf(aggregateId);
      const currentVersion = stream.length;
      if (currentVersion !== expectedVersion) {
        raise({
          type: 'OptimisticLockError',
          aggregateId,
          expectedVersion,
          actualVersion: currentVersion,
        });
      }

      const storedEvents = envelopes.map(
        (envelope, index): StoredEvent => ({
          eventId: envelope.eventId,
          aggregateId,
          aggregateType,
          eventType: envelope.payload.type,
          payload: serializer.serialize(envelope.payload),
          metadata: serializer.serializeMetadata(envelope.metadata),
          occurredAt: envelope.occurredAt,
          globalPosition: globalPosition + index + 1,
          aggregateVersion: currentVersion + index + 1,
          schemaVersion: serializer.currentSchemaVersion(envelope.payload.type),
        }),
      );
      streams.set(aggregateId, [...stream, ...storedEvents]);
      globalPosition += storedEvents.length;

      return {
        newVersion: currentVersion + storedEvents.length,
        globalPosition,
        storedEvents,
      };
    },

    getAggregateVersion: async (aggregateId) => streamOf(aggregateId).length,

    findByAggregateId: async (aggregateId, fromVersion = 0) =>
      streamOf(aggregateId).filter((event) => event.aggregateVersion > fromVersion),

    findAll: async (fromPosition = 0, limit = 1000) =>
      allEvents()
        .filter((event) => event.globalPosition > fromPosition)
        .slice(0, limit),

    findByAggregateType: async (aggregateType, fromPosition = 0, limit = 1000) =>
      allEvents()
        .filter(
          (event) => event.aggregateType === aggregateType && event.globalPosition > fromPosition,
        )
        .slice(0, limit),

    getLatestGlobalPosition: async () => globalPosition,

    findByAggregateIdUntil: async (aggregateId, until) =>
      streamOf(aggregateId).filter((event) => event.occurredAt.getTime() <= until.getTime()),

    findByAggregateIdUntilVersion: async (aggregateId, untilVersion) =>
      streamOf(aggregateId).filter((event) => event.aggregateVersion <= untilVersion),
  };
}

const byGlobalPosition = (a: StoredEvent, b: StoredEvent) => a.globalPosition - b.globalPosition;
