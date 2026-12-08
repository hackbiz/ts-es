// 移植元: framework-jdbc/src/main/kotlin/com/oghrk/es/messaging/TransactionalEventDispatcher.kt
import {
  type EventDispatcher,
  type EventEnvelope,
  type EventHandler,
  type EventSerializer,
  type EventStore,
  eventEnvelope,
  eventMetadata,
  type OutboxStore,
  outboxEntry,
  type PublishMode,
  type TopicResolver,
} from '@ts-es/core';
import type { PostgresDatabase } from './database.ts';

/** {@link createTransactionalEventDispatcher} のオプション */
export type TransactionalEventDispatcherOptions = {
  readonly database: PostgresDatabase;
  /** 同じ `database` から作ったイベントストア(`createPostgresEventStore(database, …)`) */
  readonly eventStore: EventStore;
  readonly eventSerializer: EventSerializer;
  /** OUTBOX / BOTH で必須。同じ `database` から作ったもの(`createPostgresOutboxStore(database)`) */
  readonly outboxStore?: OutboxStore;
  /** OUTBOX / BOTH で必須 */
  readonly topicResolver?: TopicResolver;
  /** 同期ハンドラー(SYNC / BOTH で、イベントの保存と同じトランザクションで呼ぶ) */
  readonly syncHandlers?: readonly EventHandler[];
  /** 既定は SYNC */
  readonly publishMode?: PublishMode;
};

/** トランザクショナルなイベントディスパッチャー */
export type TransactionalEventDispatcher = EventDispatcher & {
  /** ハンドラーを追加した新しいディスパッチャーを返す */
  withHandler(handler: EventHandler): TransactionalEventDispatcher;
  /** 公開モードを変えた新しいディスパッチャーを返す */
  withPublishMode(mode: PublishMode): TransactionalEventDispatcher;
};

/**
 * イベントストアへの保存と Outbox への書き込みを 1 つのトランザクションで行うディスパッチャーを作る
 *
 * 同期ハンドラー(SYNC / BOTH)もこのトランザクションの中で呼ぶため、ハンドラーが DomainError を
 * raise するとイベントの保存ごとロールバックする(「イベントは保存されたがリードモデルの更新だけ
 * 失敗した」状態にならない)。ハンドラーがリードモデルを同じトランザクションで更新するには、
 * 同じ `database` の `transaction` を使う(reuse で参加する)。
 *
 * - `eventStore` / `outboxStore` は同じ `database` から作ったものを渡す(別の database のストアは
 *   このトランザクションに参加しない)
 * - Outbox エントリの eventType はイベントの `type`(永続化識別子)
 * - OUTBOX / BOTH で `outboxStore` / `topicResolver` が無ければ構築時に例外を投げる
 */
export function createTransactionalEventDispatcher(
  options: TransactionalEventDispatcherOptions,
): TransactionalEventDispatcher {
  const {
    database,
    eventStore,
    eventSerializer,
    outboxStore,
    topicResolver,
    syncHandlers = [],
    publishMode = 'SYNC',
  } = options;
  if (publishMode !== 'SYNC') {
    if (outboxStore === undefined) {
      throw new Error('OutboxStore is required for OUTBOX or BOTH publish modes');
    }
    if (topicResolver === undefined) {
      throw new Error('TopicResolver is required for OUTBOX or BOTH publish modes');
    }
  }
  const handlers: readonly EventHandler[] = [...syncHandlers];

  const writeToOutbox = async (envelopes: readonly EventEnvelope[]) => {
    if (outboxStore === undefined || topicResolver === undefined) return;
    await outboxStore.saveAll(
      envelopes.map((envelope) =>
        outboxEntry({
          aggregateId: envelope.aggregateId,
          aggregateType: envelope.aggregateType,
          eventType: envelope.payload.type,
          payload: eventSerializer.serialize(envelope.payload),
          metadata: eventSerializer.serializeMetadata(envelope.metadata),
          topic: topicResolver.resolve(envelope),
          partitionKey: topicResolver.resolvePartitionKey(envelope),
        }),
      ),
    );
  };

  return {
    dispatch: async (raise, aggregateId, aggregateType, events, expectedVersion, metadata) => {
      if (events.length === 0) {
        return { newVersion: expectedVersion, globalPosition: 0, storedEvents: [] };
      }
      const eventMetadataValue = metadata ?? eventMetadata();
      const envelopes = events.map((payload) =>
        eventEnvelope({ payload, aggregateId, aggregateType, metadata: eventMetadataValue }),
      );

      // eventStore.append / outboxStore.saveAll / ハンドラー内の database.transaction は reuse で
      // このトランザクションに参加する。raise のシグナルを含む例外でロールバックする
      return database.transaction(async () => {
        const result = await eventStore.append(
          raise,
          aggregateId,
          aggregateType,
          envelopes,
          expectedVersion,
        );
        if (publishMode !== 'OUTBOX') {
          for (const envelope of envelopes) {
            for (const handler of handlers) {
              if (handler.canHandle(envelope.payload)) await handler.handle(raise, envelope);
            }
          }
        }
        if (publishMode !== 'SYNC') await writeToOutbox(envelopes);
        return result;
      });
    },

    withHandler: (handler) =>
      createTransactionalEventDispatcher({ ...options, syncHandlers: [...handlers, handler] }),

    withPublishMode: (mode) =>
      createTransactionalEventDispatcher({ ...options, publishMode: mode }),
  };
}
