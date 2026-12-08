// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/saga/SagaStore.kt
import type { SagaState, SagaStatus } from './saga.ts';
import type { PendingSagaCommand, SagaCommandStore } from './saga-command-store.ts';

/**
 * 保存された Saga の状態と、楽観ロックのバージョンの組
 *
 * バージョンは状態に持たせない(利用者が定義する状態の型を変えずに済むように)。
 * {@link SagaStore.update} に渡して競合を検出する。
 */
export type SagaStateEnvelope<S extends SagaState = SagaState> = {
  readonly state: S;
  readonly version: number;
};

/**
 * Saga の状態のストア
 *
 * Saga タイプをまたいで使うため、状態は {@link SagaState} として扱う(各 Saga の型への絞り込みは
 * SagaManager が sagaType で行う)。at-least-once 配信のもとで正しく動くよう、書き込みは 2 系統に分かれる:
 * - {@link SagaStore.insert}: 新規開始。既にあれば失敗する(開始イベントの再配信による巻き戻りを防ぐ)
 * - {@link SagaStore.update}: 既存の遷移。バージョンが一致しなければ失敗する(並行遷移の競合検出)
 */
export interface SagaStore {
  /**
   * 新しい Saga の状態をバージョン 1 で保存する
   *
   * @returns 保存できたら true。同じ (sagaType, sagaId) が既にあれば false(開始イベントの再配信。
   *   呼び出し側は無視すればよい)
   */
  insert(sagaType: string, state: SagaState): Promise<boolean>;
  /**
   * 既存の Saga の状態を楽観ロック付きで更新する(バージョンを 1 進める)
   *
   * @param expectedVersion {@link SagaStore.load} で取得した時点のバージョン
   * @returns 更新できたら true。バージョンが一致しない(並行遷移に負けた)場合は false。
   *   イベントは at-least-once で再配信されるため、呼び出し側は遷移を破棄してよい
   */
  update(sagaType: string, state: SagaState, expectedVersion: number): Promise<boolean>;
  /**
   * 状態の更新と、発行するコマンドの保存を行う
   *
   * トランザクションを持つ実装は、両者を 1 トランザクションで行うこと(状態の保存後・コマンドの
   * 保存前のクラッシュでコマンドが失われないように)。
   *
   * @returns 更新できたら true({@link SagaStore.update} と同じ楽観ロックの意味)。false ならコマンドは保存しない
   */
  updateWithCommands(
    sagaType: string,
    state: SagaState,
    expectedVersion: number,
    commands: readonly PendingSagaCommand[],
    commandStore: SagaCommandStore,
  ): Promise<boolean>;
  /** Saga の状態をバージョン付きで取得する。無ければ undefined */
  load(sagaType: string, sagaId: string): Promise<SagaStateEnvelope | undefined>;
  /** Saga の状態を削除する */
  delete(sagaType: string, sagaId: string): Promise<void>;
  /** 指定したステータスの Saga を取得する */
  findByStatus(sagaType: string, status: SagaStatus): Promise<readonly SagaStateEnvelope[]>;
  /** タイムアウト時刻を過ぎた、終了していない(COMPLETED / FAILED / TIMED_OUT 以外の)Saga を取得する */
  findTimedOut(sagaType: string): Promise<readonly SagaStateEnvelope[]>;
  /** 相関IDで Saga を取得する。無ければ undefined */
  findByCorrelationId(
    sagaType: string,
    correlationId: string,
  ): Promise<SagaStateEnvelope | undefined>;
}

/** Saga の状態のシリアライザ。失敗は例外で通知する */
export interface SagaStateSerializer {
  serialize(state: SagaState, sagaType: string): Uint8Array;
  deserialize(payload: Uint8Array, sagaType: string): SagaState;
}
