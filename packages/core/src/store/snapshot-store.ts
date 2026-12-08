// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/store/SnapshotStore.kt

/**
 * スナップショットストア
 *
 * 集約タイプをまたいで使うため、状態は `unknown` として扱う。状態の型はスナップショットを
 * 保存したリポジトリ(集約タイプ)が知っている。
 */
export interface SnapshotStore {
  /** スナップショットを保存する。同じ (aggregateId, aggregateType) があれば上書きする */
  save(snapshot: AggregateSnapshot<unknown>): Promise<void>;
  /** スナップショットを取得する。無ければ undefined */
  load(aggregateId: string, aggregateType: string): Promise<AggregateSnapshot<unknown> | undefined>;
  /**
   * スナップショットのバージョンだけを取得する。無ければ undefined
   *
   * スナップショット要否の判定(保存時)で使うため、集約状態のデシリアライズを避けること。
   */
  loadVersion(aggregateId: string, aggregateType: string): Promise<number | undefined>;
  /** スナップショットを削除する */
  delete(aggregateId: string, aggregateType: string): Promise<void>;
  /** 指定時刻より前に作成されたスナップショットを削除する */
  deleteOlderThan(olderThan: Date): Promise<void>;
}

/** 集約のスナップショット */
export type AggregateSnapshot<A> = {
  readonly aggregateId: string;
  readonly aggregateType: string;
  /** スナップショット時点の集約のバージョン */
  readonly version: number;
  /** 集約(version を含む) */
  readonly state: A;
  readonly createdAt: Date;
};

/** スナップショットを作る。createdAt を省略すると現在時刻 */
export function aggregateSnapshot<A>(
  init: Omit<AggregateSnapshot<A>, 'createdAt'> & { readonly createdAt?: Date },
): AggregateSnapshot<A> {
  return { ...init, createdAt: init.createdAt ?? new Date() };
}

/**
 * スナップショットの状態のシリアライザ
 *
 * 永続化するスナップショットストア(`createPostgresSnapshotStore` など)が使う。
 * 失敗は例外で通知する。
 */
export interface SnapshotSerializer {
  /** 集約をバイト列にする */
  serialize(state: unknown, aggregateType: string): Uint8Array;
  /** バイト列から集約を復元する */
  deserialize(payload: Uint8Array, aggregateType: string): unknown;
}
