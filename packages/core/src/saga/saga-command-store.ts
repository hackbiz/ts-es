// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/saga/SagaCommandStore.kt
import { generateUuidV7 } from '../aggregate/aggregate-id.ts';
import type { SagaCommand } from './saga.ts';

/**
 * 保存された Saga コマンドのステータス
 *
 * 遷移: PENDING → PROCESSED(配送成功)/ PENDING → DEAD(リトライ上限超過。自動では再配送しない)
 */
export type PendingSagaCommandStatus = 'PENDING' | 'PROCESSED' | 'DEAD';

/**
 * 配送待ちの Saga コマンド
 *
 * Saga の状態遷移と同じトランザクションで保存し、ディスパッチに失敗したら
 * {@link SagaCommandStore} 経由でリトライする(at-least-once 配送)。
 */
export type PendingSagaCommand = {
  readonly id: string;
  readonly sagaType: string;
  readonly sagaId: string;
  /** コマンドの `type` */
  readonly commandType: string;
  /** 保存した時点のコマンドの commandId */
  readonly commandId: string;
  readonly payload: Uint8Array;
  readonly status: PendingSagaCommandStatus;
  readonly retryCount: number;
  readonly createdAt: Date;
  readonly processedAt?: Date;
  readonly errorMessage?: string;
};

/**
 * 配送待ちの Saga コマンドを作る
 *
 * 省略した項目の既定値: id は UUIDv7、status は PENDING、retryCount は 0、createdAt は現在時刻。
 */
export function pendingSagaCommand(
  init: Pick<PendingSagaCommand, 'sagaType' | 'sagaId' | 'commandType' | 'commandId' | 'payload'> &
    Partial<PendingSagaCommand>,
): PendingSagaCommand {
  return {
    ...init,
    id: init.id ?? generateUuidV7(),
    status: init.status ?? 'PENDING',
    retryCount: init.retryCount ?? 0,
    createdAt: init.createdAt ?? new Date(),
  };
}

/** Saga コマンドのストア。Outbox と同じく「PENDING のままリトライし、上限を超えたら DEAD」 */
export interface SagaCommandStore {
  /**
   * コマンドを保存する
   *
   * {@link SagaStore.updateWithCommands} から、Saga の状態の更新と同じトランザクションで呼ばれる。
   */
  saveAll(commands: readonly PendingSagaCommand[]): Promise<void>;
  /** 配送待ちのコマンドを作成順に取得する(既定は 50 件まで) */
  findPending(limit?: number): Promise<readonly PendingSagaCommand[]>;
  /** コマンドを配送済み(PROCESSED)にする */
  markAsProcessed(id: string): Promise<void>;
  /**
   * コマンドの配送失敗を記録する
   *
   * retryCount を増やし、ステータスは PENDING のまま(リトライの対象)。増やした後の retryCount が
   * `maxRetryCount` を超えたら DEAD にする。PENDING 以外のコマンドは変更しない。
   *
   * @returns 更新後のステータス
   */
  markAsFailed(
    id: string,
    errorMessage: string,
    maxRetryCount: number,
  ): Promise<PendingSagaCommandStatus>;
  /** 指定時刻より前に配送済みになったコマンドを削除する */
  deleteProcessed(olderThan: Date): Promise<void>;
}

/** Saga コマンドのシリアライザ。保存とリトライ時の復元に使う。失敗は例外で通知する */
export interface SagaCommandSerializer {
  serialize(command: SagaCommand): Uint8Array;
  /** @param commandType コマンドの `type` */
  deserialize(payload: Uint8Array, commandType: string): SagaCommand;
}
