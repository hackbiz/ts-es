// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/messaging/PublishMode.kt

/**
 * イベントの公開モード
 *
 * - `SYNC`: 同期のみ。イベントハンドラーを直接呼ぶ(リードモデルの即時更新)
 * - `OUTBOX`: 非同期のみ。Outbox から Kafka 経由で配信する(外部サービスへの配信)
 * - `BOTH`: 両方。リードモデルを即時更新し、外部サービスへは Kafka 経由で配信する
 */
export type PublishMode = 'SYNC' | 'OUTBOX' | 'BOTH';
