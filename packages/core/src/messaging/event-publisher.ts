// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/messaging/EventPublisher.kt

/** メッセージの公開者(Kafka などへの送信) */
export interface EventPublisher {
  /**
   * メッセージを公開する
   *
   * @param topic 送信先トピック
   * @param key パーティションキー
   * @param payload メッセージ本文
   * @param headers 追加ヘッダー
   */
  publish(
    topic: string,
    key: string,
    payload: Uint8Array,
    headers?: Readonly<Record<string, string>>,
  ): Promise<void>;
  /** 複数メッセージをまとめて公開する */
  publishBatch(messages: readonly PublishMessage[]): Promise<void>;
  /** 接続を閉じる */
  close(): Promise<void>;
}

/** 公開するメッセージ */
export type PublishMessage = {
  readonly topic: string;
  readonly key: string;
  readonly payload: Uint8Array;
  readonly headers?: Readonly<Record<string, string>>;
};
