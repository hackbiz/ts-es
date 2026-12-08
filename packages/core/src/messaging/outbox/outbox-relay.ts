// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/messaging/outbox/OutboxRelay.kt
// (EmbeddedOutboxRelay。StandaloneOutboxRelay は移植しない)
import { hostname } from 'node:os';
import { isRaiseSignal } from '../../error/raise.ts';
import { createBackground, repeatEvery } from '../../internal/background.ts';
import { errorMessage, type Logger } from '../../logger.ts';
import type { EventPublisher } from '../event-publisher.ts';
import type { OutboxEntry } from './outbox-entry.ts';
import type { OutboxStore } from './outbox-store.ts';

/** Outbox Relay の設定(時間はミリ秒) */
export type OutboxRelayConfig = {
  /** ポーリング間隔(既定は 100) */
  readonly pollingInterval: number;
  /** 1回のポーリングで取得する最大エントリ数(既定は 100) */
  readonly batchSize: number;
  /** 最大リトライ回数。超えたエントリは DEAD になり、自動ではリトライしない(既定は 5) */
  readonly maxRetryCount: number;
  /** リトライのバックオフの基準値。retryCount に応じて 2 倍ずつ増える(既定は 1000) */
  readonly retryBackoff: number;
  /** リトライのバックオフの上限(既定は 60000) */
  readonly retryBackoffMax: number;
  /** Relay インスタンスの識別子。クレームの所有者として記録する(既定はホスト名 + ランダムな UUID) */
  readonly instanceId: string;
  /**
   * クレームの lease 期間(既定は 30000)
   *
   * インスタンスがクラッシュした場合、この期間の後に他のインスタンスが未処理のエントリを回収する。
   */
  readonly claimLease: number;
  /** 処理済みエントリの保持期間(既定は 24 時間) */
  readonly retentionPeriod: number;
  /** 処理済みエントリを削除する間隔(既定は 1 時間) */
  readonly cleanupInterval: number;
};

/** Outbox のエントリをポーリングしてメッセージブローカーへ配信する */
export interface OutboxRelay {
  /** 1回のポーリングを実行し、配信したエントリ数を返す */
  processOnce(): Promise<number>;
  /** バックグラウンドでのポーリングと、処理済みエントリの定期削除を開始する */
  start(): void;
  /** ポーリングを停止する。処理中のバッチがあれば、その完了を待つ */
  stop(): Promise<void>;
  /** 実行中かどうか */
  readonly isRunning: boolean;
}

/** retryCount に応じたバックオフの倍率の上限(2^16 倍) */
const MAX_BACKOFF_SHIFT = 16;

/**
 * 同一プロセス内で動く Outbox Relay を作る
 *
 * ```ts
 * const relay = createOutboxRelay({ outboxStore, eventPublisher, config: { pollingInterval: 100 } });
 * relay.start();
 * // 終了時
 * await relay.stop();
 * ```
 *
 * - エントリを集約単位でクレームし、集約ごとに seq 順で配信する。複数インスタンスで動かしてよい
 * - 配信に失敗したエントリは指数バックオフでリトライし、同じ集約の後続はその回は配信しない(順序の保証)
 * - リトライ上限を超えたエントリは DEAD にして、同じ集約の後続を解放する
 *
 * @param options.logger 失敗のログの出力先(既定は `console`)
 * @param options.signal 中断されると Relay を止める(移植元で注入する CoroutineScope に当たる)
 */
export function createOutboxRelay(options: {
  readonly outboxStore: OutboxStore;
  readonly eventPublisher: EventPublisher;
  readonly config?: Partial<OutboxRelayConfig>;
  readonly logger?: Logger;
  readonly signal?: AbortSignal;
}): OutboxRelay {
  const { outboxStore, eventPublisher, logger = console } = options;
  const config: OutboxRelayConfig = {
    pollingInterval: 100,
    batchSize: 100,
    maxRetryCount: 5,
    retryBackoff: 1000,
    retryBackoffMax: 60_000,
    instanceId: `${hostname()}-${crypto.randomUUID()}`,
    claimLease: 30_000,
    retentionPeriod: 24 * 60 * 60 * 1000,
    cleanupInterval: 60 * 60 * 1000,
    ...options.config,
  };

  const backoffFor = (retryCount: number) =>
    Math.min(
      config.retryBackoff * 2 ** Math.min(retryCount, MAX_BACKOFF_SHIFT),
      config.retryBackoffMax,
    );

  /** 1 エントリを配信する。BLOCKED はこの集約の後続を次回のポーリングまで保留することを表す */
  const handleEntry = async (
    entry: OutboxEntry,
    now: Date,
  ): Promise<'PUBLISHED' | 'DEAD' | 'BLOCKED'> => {
    // バックオフ中
    if (entry.nextRetryAt !== undefined && entry.nextRetryAt.getTime() > now.getTime()) {
      return 'BLOCKED';
    }

    try {
      await eventPublisher.publish(entry.topic, entry.partitionKey, entry.payload, {
        eventType: entry.eventType,
        aggregateType: entry.aggregateType,
        aggregateId: entry.aggregateId,
        // メタデータのバイト列は base64 文字列としてヘッダーに載せる
        metadata: Buffer.from(entry.metadata).toString('base64'),
      });
      await outboxStore.markAsProcessed(entry.id);
      return 'PUBLISHED';
    } catch (error) {
      if (isRaiseSignal(error)) throw error;
      const message = errorMessage(error);
      const status = await outboxStore.markAsFailed(
        entry.id,
        message,
        new Date(now.getTime() + backoffFor(entry.retryCount)),
        config.maxRetryCount,
      );
      if (status === 'DEAD') {
        logger.warn(
          `Outbox entry moved to DEAD after ${entry.retryCount + 1} retries ` +
            `(delivery order for aggregate ${entry.aggregateId} is no longer guaranteed): ` +
            `${entry.id} (${entry.eventType}) - ${message}`,
        );
        // 恒久失敗は後続を解放する(ブロックし続けると運用の介入なしでは進まない)
        return 'DEAD';
      }
      logger.error(`Failed to process outbox entry (will retry): ${entry.id} - ${message}`);
      return 'BLOCKED';
    }
  };

  const processOnce = async (): Promise<number> => {
    const now = new Date();
    // 集約単位の lease クレームにより、複数インスタンスで動かしても
    // 同じ集約のイベントは 1 つのインスタンスだけが処理する
    const entries = await outboxStore.claimPending(
      config.instanceId,
      config.batchSize,
      new Date(now.getTime() + config.claimLease),
      now,
    );

    // 同じ集約のイベントの順序を保つため、集約ごとに seq 順で処理し、
    // バックオフ中またはリトライ待ちのエントリ以降はその集約の後続を飛ばす
    let processed = 0;
    for (const group of Map.groupBy(entries, (entry) => entry.aggregateId).values()) {
      for (const entry of group) {
        const outcome = await handleEntry(entry, now);
        if (outcome === 'BLOCKED') break;
        if (outcome === 'PUBLISHED') processed++;
      }
    }
    return processed;
  };

  const logError = (failure: string) => (error: unknown) =>
    logger.error(`${failure}: ${errorMessage(error)}`);

  const poll = (signal: AbortSignal) =>
    repeatEvery(
      config.pollingInterval,
      signal,
      processOnce,
      logError('Error in outbox relay polling'),
      {
        immediately: true,
      },
    );

  const cleanup = (signal: AbortSignal) =>
    repeatEvery(
      config.cleanupInterval,
      signal,
      () => outboxStore.deleteProcessed(new Date(Date.now() - config.retentionPeriod)),
      logError('Error in outbox cleanup'),
    );

  const background = createBackground(options.signal);

  return {
    processOnce,
    start: () => {
      if (background.isRunning) {
        logger.warn('OutboxRelay is already running');
        return;
      }
      background.start([poll, cleanup]);
    },
    stop: () => background.stop(),
    get isRunning() {
      return background.isRunning;
    },
  };
}
