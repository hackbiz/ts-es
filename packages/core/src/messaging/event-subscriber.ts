// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/messaging/EventSubscriber.kt

/** メッセージの購読者(Kafka などからの受信) */
export interface EventSubscriber {
  /**
   * トピックを購読し、受信したメッセージを返す
   *
   * 反復を途中で終える(`break` など)と購読を止める。
   *
   * @param topics 購読するトピック
   * @param groupId コンシューマーグループID
   */
  subscribe(topics: readonly string[], groupId: string): AsyncIterable<ReceivedMessage>;
  /** 購読を停止する */
  close(): Promise<void>;
}

/** 受信したメッセージ */
export type ReceivedMessage = {
  readonly topic: string;
  readonly partition: number;
  readonly offset: number;
  readonly key?: string;
  readonly payload: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  /** ブローカーのタイムスタンプ(epoch ミリ秒) */
  readonly timestamp: number;
  /** メッセージをコミットする(処理完了) */
  commit(): Promise<void>;
};

/**
 * 受信メッセージを作る
 *
 * `commit` は購読の実装(Kafka など)が渡すコミット処理。省略するとコミットは何もしない。
 */
export function receivedMessage(
  init: Omit<ReceivedMessage, 'commit'> & { readonly commit?: () => Promise<void> },
): ReceivedMessage {
  return { ...init, commit: init.commit ?? (async () => {}) };
}
