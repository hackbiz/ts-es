// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/messaging/EventConsumer.kt

import { isRaiseSignal } from '../error/raise.ts';
import type { DomainEvent } from '../event/event.ts';
import { createBackground, sleep } from '../internal/background.ts';
import { errorMessage, type Logger } from '../logger.ts';
import type { EventSerializer } from '../store/event-serializer.ts';
import type { AsyncEventHandler } from './async-event-handler.ts';
import type { EventPublisher } from './event-publisher.ts';
import type { EventSubscriber, ReceivedMessage } from './event-subscriber.ts';

/**
 * ハンドラーが失敗したときの戦略
 *
 * - `LOG_AND_CONTINUE`: ログに出して次のメッセージを処理する(失敗したメッセージはコミットしない)
 * - `STOP_ON_ERROR`: コンシューマーを停止する
 * - `DEAD_LETTER`: 再試行し、失敗が続いたら DLQ トピックへ退避してコミットする({@link DlqConfig} が必須)
 */
export type ErrorStrategy = 'LOG_AND_CONTINUE' | 'STOP_ON_ERROR' | 'DEAD_LETTER';

/**
 * Dead Letter Queue の設定
 *
 * 処理に失敗したメッセージを `maxDeliveryAttempts` 回まで再試行し、すべて失敗したら DLQ トピックへ
 * 退避してコミットする(poison message でパーティションが止まるのを防ぐ)。DLQ への退避自体が
 * 失敗した場合はコミットせず、メッセージは再配信される(at-least-once を保つ)。
 *
 * Outbox の DEAD ステータス(publish 側の恒久失敗、DB に保持)とは別の仕組み。
 */
export type DlqConfig = {
  /** DLQ トピックへの送信に使う EventPublisher */
  readonly publisher: EventPublisher;
  /** 元のトピックから DLQ トピック名を決める(既定は `<topic>.dlq`) */
  readonly topicResolver?: (originalTopic: string) => string;
  /** 最大試行回数(初回を含む。既定は 3) */
  readonly maxDeliveryAttempts?: number;
  /** 再試行の基準間隔(ミリ秒。試行ごとに 2 倍になる。既定は 100) */
  readonly retryBackoff?: number;
};

/** EventConsumer の設定 */
export type EventConsumerConfig = {
  /** コンシューマーグループID */
  readonly groupId: string;
  /** ハンドラーが失敗したときの戦略(既定は `LOG_AND_CONTINUE`) */
  readonly errorStrategy?: ErrorStrategy;
  /** ハンドラーが失敗したときに呼ぶ処理 */
  readonly errorHandler?: (message: ReceivedMessage, error: unknown) => void | Promise<void>;
  /** すべてのハンドラーの処理が終わったらメッセージをコミットするか(既定は true) */
  readonly autoCommit?: boolean;
  /** `DEAD_LETTER` の DLQ の設定。`DEAD_LETTER` では必須 */
  readonly dlq?: DlqConfig;
};

/** 受信メッセージのハンドラー */
export type MessageHandler = (message: ReceivedMessage) => Promise<void>;

/** デシリアライズ済みイベントのハンドラー */
export type ConsumedEventHandler = (event: DomainEvent, message: ReceivedMessage) => Promise<void>;

/**
 * トピックとハンドラーを登録して開始・停止するだけでイベントを消費できるコンシューマー
 *
 * {@link EventSubscriber}(低レベルの購読 API)の上に構築する。ハンドラーは開始前に登録する。
 */
export interface EventConsumer {
  /** トピック(複数可)に {@link AsyncEventHandler} を登録する */
  addHandler(topics: string | readonly string[], handler: AsyncEventHandler): void;
  /** トピック(複数可)に受信メッセージのハンドラーを登録する */
  onMessage(topics: string | readonly string[], handler: MessageHandler): void;
  /** トピック(複数可)にデシリアライズ済みイベントのハンドラーを登録する */
  onEvent(topics: string | readonly string[], handler: ConsumedEventHandler): void;
  /**
   * 購読を開始する
   *
   * ハンドラーが 1 つも登録されていない場合と、実行中の場合は例外を投げる。
   */
  start(): void;
  /** 購読を閉じて停止する。処理中のメッセージがあれば、その完了を待つ */
  stop(): Promise<void>;
  /** 実行中かどうか */
  readonly isRunning: boolean;
}

type RegisteredHandler =
  | { readonly kind: 'async'; readonly handler: AsyncEventHandler }
  | { readonly kind: 'event'; readonly handler: ConsumedEventHandler }
  | { readonly kind: 'message'; readonly handler: MessageHandler };

/**
 * EventConsumer を作る
 *
 * ```ts
 * const consumer = createEventConsumer({
 *   subscriber,
 *   config: { groupId: 'notification-service', errorStrategy: 'DEAD_LETTER', dlq: { publisher } },
 *   eventSerializer,
 * });
 * consumer.addHandler('events.user', welcomeMailSender);
 * consumer.onEvent('events.order', async (event, message) => { … });
 * consumer.start();
 * // 終了時
 * await consumer.stop();
 * ```
 *
 * - メッセージはトピックに登録したハンドラーへ登録順に渡す。`AsyncEventHandler` はヘッダーの
 *   eventType が `handledEventTypes` に含まれるメッセージだけを受け取る
 * - イベントのデシリアライズには `eventSerializer` が必要。スキーマバージョンはヘッダーの
 *   `schemaVersion`、無ければ現在のバージョンを使う
 * - すべてのハンドラーが成功したら(`autoCommit` が true なら)メッセージをコミットする
 *
 * @param options.logger 失敗のログの出力先(既定は `console`)
 * @param options.signal 中断されるとコンシューマーを止める(移植元で注入する CoroutineScope に当たる)
 */
export function createEventConsumer(options: {
  readonly subscriber: EventSubscriber;
  readonly config: EventConsumerConfig;
  readonly eventSerializer?: EventSerializer;
  readonly logger?: Logger;
  readonly signal?: AbortSignal;
}): EventConsumer {
  const { subscriber, eventSerializer, logger = console } = options;
  const {
    groupId,
    errorStrategy = 'LOG_AND_CONTINUE',
    errorHandler,
    autoCommit = true,
  } = options.config;
  const dlq = options.config.dlq && {
    publisher: options.config.dlq.publisher,
    topicResolver: options.config.dlq.topicResolver ?? ((topic: string) => `${topic}.dlq`),
    maxDeliveryAttempts: options.config.dlq.maxDeliveryAttempts ?? 3,
    retryBackoff: options.config.dlq.retryBackoff ?? 100,
  };
  if (errorStrategy === 'DEAD_LETTER' && dlq === undefined) {
    throw new Error("ErrorStrategy 'DEAD_LETTER' requires DlqConfig (EventConsumerConfig.dlq).");
  }
  if (dlq !== undefined && dlq.maxDeliveryAttempts < 1) {
    throw new Error('maxDeliveryAttempts must be >= 1');
  }

  const handlers = new Map<string, RegisteredHandler[]>();
  const background = createBackground(options.signal);

  const register = (topics: string | readonly string[], handler: RegisteredHandler) => {
    if (background.isRunning) {
      throw new Error('Cannot register handlers after EventConsumer has started.');
    }
    for (const topic of typeof topics === 'string' ? [topics] : topics) {
      handlers.set(topic, [...(handlers.get(topic) ?? []), handler]);
    }
  };

  const location = (message: ReceivedMessage) =>
    `topic=${message.topic} partition=${message.partition} offset=${message.offset}`;

  const deserializeEvent = (message: ReceivedMessage): DomainEvent => {
    if (eventSerializer === undefined) {
      throw new Error('EventSerializer is required for event deserialization.');
    }
    const eventType = message.headers.eventType;
    if (eventType === undefined) {
      throw new Error("Header 'eventType' is required for event deserialization.");
    }
    // メッセージは publish 時に最新のスキーマでシリアライズされるため、
    // ヘッダーに schemaVersion があればそれを、なければ現在のバージョンを使う
    const header = message.headers.schemaVersion;
    const schemaVersion =
      header !== undefined && /^-?\d+$/.test(header)
        ? Number(header)
        : eventSerializer.currentSchemaVersion(eventType);
    return eventSerializer.deserialize(message.payload, eventType, schemaVersion);
  };

  const processMessage = async (message: ReceivedMessage) => {
    for (const registered of handlers.get(message.topic) ?? []) {
      switch (registered.kind) {
        case 'async': {
          const eventType = message.headers.eventType;
          if (eventType !== undefined && registered.handler.handledEventTypes.has(eventType)) {
            await registered.handler.handle(deserializeEvent(message), message);
          }
          break;
        }
        case 'event':
          await registered.handler(deserializeEvent(message), message);
          break;
        case 'message':
          await registered.handler(message);
          break;
      }
    }
  };

  const publishToDlq = async (
    message: ReceivedMessage,
    error: unknown,
    target: NonNullable<typeof dlq>,
    attempts: number,
  ) => {
    const dlqTopic = target.topicResolver(message.topic);
    await target.publisher.publish(dlqTopic, message.key ?? message.topic, message.payload, {
      ...message.headers,
      'dlq.original-topic': message.topic,
      'dlq.original-partition': String(message.partition),
      'dlq.original-offset': String(message.offset),
      'dlq.error-class': error instanceof Error ? error.name : typeof error,
      'dlq.error-message': errorMessage(error),
      'dlq.delivery-attempts': String(attempts),
      'dlq.failed-at': String(Date.now()),
    });
    logger.error(
      `Message moved to DLQ topic=${dlqTopic} after ${attempts} attempts ` +
        `(original ${location(message)}): ${errorMessage(error)}`,
    );
  };

  /**
   * `DEAD_LETTER` なら失敗を再試行し、試行回数を使い切ったら DLQ へ退避する。退避に成功すれば
   * 正常に終わり、呼び出し元がコミットする。DLQ への publish 自体の失敗は例外として伝わる
   *
   * @returns 再試行の待機中に停止された場合は false(コミットしない)
   */
  const processWithRetry = async (
    message: ReceivedMessage,
    signal: AbortSignal,
  ): Promise<boolean> => {
    if (errorStrategy !== 'DEAD_LETTER' || dlq === undefined) {
      await processMessage(message);
      return true;
    }

    let backoff = dlq.retryBackoff;
    for (let attempt = 1; ; attempt++) {
      try {
        await processMessage(message);
        return true;
      } catch (error) {
        if (isRaiseSignal(error)) throw error;
        if (attempt >= dlq.maxDeliveryAttempts) {
          await publishToDlq(message, error, dlq, attempt);
          return true;
        }
        logger.warn(
          `Handler failed (attempt ${attempt}/${dlq.maxDeliveryAttempts}) for ${location(message)}: ` +
            errorMessage(error),
        );
        if (!(await sleep(backoff, signal))) return false;
        backoff *= 2;
      }
    }
  };

  /** @returns コンシューマーを止める場合は true */
  const handleError = async (message: ReceivedMessage, error: unknown): Promise<boolean> => {
    logger.error(`Error processing message from ${location(message)}: ${errorMessage(error)}`);
    await errorHandler?.(message, error);

    switch (errorStrategy) {
      case 'LOG_AND_CONTINUE':
        return false;
      case 'STOP_ON_ERROR':
        logger.error('Stopping EventConsumer due to error (STOP_ON_ERROR strategy)');
        return true;
      case 'DEAD_LETTER':
        // ここに来るのは DLQ への退避自体が失敗した場合。コミットしていないため再配信される
        logger.error(
          'Failed to move message to DLQ; offset not committed, message will be redelivered ' +
            `(${location(message)})`,
        );
        return false;
    }
  };

  const closeSubscriber = async () => {
    try {
      await subscriber.close();
    } catch (error) {
      logger.error(`Failed to close EventSubscriber: ${errorMessage(error)}`);
    }
  };

  const consume = async (signal: AbortSignal) => {
    // 受信待ちの反復を終わらせるため、停止時は購読を閉じる
    const onAbort = () => void closeSubscriber();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      for await (const message of subscriber.subscribe([...handlers.keys()], groupId)) {
        if (signal.aborted) break;
        let stop = false;
        try {
          if (await processWithRetry(message, signal)) {
            if (autoCommit) await message.commit();
          }
        } catch (error) {
          stop = await handleError(message, error);
        }
        if (stop) {
          await closeSubscriber();
          break;
        }
      }
    } catch (error) {
      // 購読自体の失敗や errorHandler の失敗。呼び出し元がいないため、ログに出して停止する
      logger.error(`EventConsumer stopped due to an unexpected error: ${errorMessage(error)}`);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };

  return {
    addHandler: (topics, handler) => register(topics, { kind: 'async', handler }),
    onMessage: (topics, handler) => register(topics, { kind: 'message', handler }),
    onEvent: (topics, handler) => register(topics, { kind: 'event', handler }),
    start: () => {
      if (handlers.size === 0) {
        throw new Error('No handlers registered. Register at least one handler before starting.');
      }
      if (background.isRunning) throw new Error('EventConsumer is already running.');
      background.start([consume]);
    },
    stop: () => background.stop(),
    get isRunning() {
      return background.isRunning;
    },
  };
}
