// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/messaging/AsyncEventHandler.kt
import type { DomainEvent } from '../event/event.ts';
import type { ReceivedMessage } from './event-subscriber.ts';

/**
 * 非同期イベントハンドラー(コンシューマー側で使う)
 *
 * 同期の {@link EventHandler} に対応する非同期版。通知の送信や外部 API との連携など、
 * イベント保存のトランザクションの外で行う処理に使う。失敗は例外で通知する
 * ({@link EventConsumerConfig.errorStrategy} に従って処理される)。
 */
export interface AsyncEventHandler {
  /**
   * 処理するイベントタイプ
   *
   * メッセージヘッダーの eventType(永続化識別子 = イベントの `type`)と突き合わせる。
   */
  readonly handledEventTypes: ReadonlySet<string>;
  /** イベントを処理する */
  handle(event: DomainEvent, message: ReceivedMessage): Promise<void>;
}
