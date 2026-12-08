// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/projection/ProjectionCheckpoint.kt

/** プロジェクションのチェックポイント。Projector ごとに最後に処理したイベントの位置を記録する */
export interface ProjectionCheckpoint {
  /** 最後に処理したグローバルポジション。処理履歴が無ければ 0 */
  getLastProcessedPosition(projectorId: string): Promise<number>;
  /** 最後に処理したグローバルポジションを保存する */
  saveCheckpoint(projectorId: string, position: number): Promise<void>;
  /** チェックポイントを削除する(リビルドの前に呼ぶ) */
  deleteCheckpoint(projectorId: string): Promise<void>;
  /** すべてのチェックポイント(Projector ID → ポジション) */
  getAllCheckpoints(): Promise<ReadonlyMap<string, number>>;
}
