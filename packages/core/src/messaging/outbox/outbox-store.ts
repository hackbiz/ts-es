// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/messaging/outbox/OutboxStore.kt
import type { OutboxEntry, OutboxStatus } from './outbox-entry.ts';

/** Outbox ストア */
export interface OutboxStore {
  /** エントリを保存する。seq はストアが採番する */
  save(entry: OutboxEntry): Promise<void>;
  /** 複数のエントリを順に保存する */
  saveAll(entries: readonly OutboxEntry[]): Promise<void>;
  /**
   * PENDING のエントリを seq 順に取得する(クレームしない。監視用)
   *
   * バックオフ中(nextRetryAt が未来)のエントリも含む。複数の Relay インスタンスで処理する場合は
   * {@link OutboxStore.claimPending} を使うこと。
   *
   * @param limit 取得する最大数(既定は 100)
   */
  findPending(limit?: number): Promise<readonly OutboxEntry[]>;
  /**
   * PENDING のエントリを `instanceId` でクレームし、seq 順に返す
   *
   * lease 方式のクレームで複数の Relay インスタンスが分担する:
   * - クレームできるのは「未クレーム / lease 失効 / 自インスタンスのクレーム」のエントリだけ
   * - **同一集約に他インスタンスの有効なクレームが 1 件でもあれば、その集約は丸ごと除外する**
   *   (同一集約のイベントが複数インスタンスに分かれて順序が崩れるのを防ぐ)
   * - クレームしたインスタンスがクラッシュしても、lease の失効後に他のインスタンスが回収できる
   *   (publish 済み・markAsProcessed 前のクラッシュは再配信 = at-least-once)
   *
   * バックオフ中のエントリも含めて返す。集約単位のスキップは呼び出し側(Relay)が判断する。
   *
   * @param leaseUntil クレームの有効期限
   * @param now 現在時刻(lease の失効判定の基準)
   */
  claimPending(
    instanceId: string,
    limit: number,
    leaseUntil: Date,
    now: Date,
  ): Promise<readonly OutboxEntry[]>;
  /** ステータスでエントリを seq 順に取得する(既定は 100 件まで) */
  findByStatus(status: OutboxStatus, limit?: number): Promise<readonly OutboxEntry[]>;
  /** エントリを処理済み(PROCESSED)にする */
  markAsProcessed(id: string): Promise<void>;
  /**
   * エントリの配信失敗を記録する
   *
   * retryCount を原子的に増やし、`nextRetryAt` を設定してクレームを解放する。ステータスは PENDING のまま
   * (次回のポーリングでリトライされる)。増やした後の retryCount が `maxRetryCount` を超えたら DEAD にする。
   * PENDING 以外のエントリは変更しない。
   *
   * @returns 更新後のステータス(PENDING = リトライ待ち / DEAD = 恒久失敗)
   */
  markAsFailed(
    id: string,
    errorMessage: string,
    nextRetryAt: Date,
    maxRetryCount: number,
  ): Promise<OutboxStatus>;
  /** 指定時刻より前に処理済みになったエントリを削除する */
  deleteProcessed(olderThan: Date): Promise<void>;
  /** ID でエントリを取得する。無ければ undefined */
  findById(id: string): Promise<OutboxEntry | undefined>;
}
