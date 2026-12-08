// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/application/event/handler/UserCreationProcessManager.kt
import {
  asCausationMetadata,
  dispatchAwe,
  type EventDispatcher,
  type EventHandler,
} from '@ts-es/core';
import type { SampleEvent } from '../../domain/model/sample-event.ts';
import { User } from '../../domain/model/user/user.ts';

/**
 * メールアドレスの予約(ユーザー登録によるもの)を受けて、ユーザーを作るプロセスマネージャー
 *
 * 同期ハンドラーとして予約と同じトランザクションで動くため、ユーザーの作成に失敗すると予約ごと巻き戻る。
 */
export const userCreationProcessManager = (
  dispatcher: EventDispatcher,
): EventHandler<SampleEvent> => ({
  canHandle: (event: SampleEvent) => event.type === 'EmailReserved' && event.userName !== undefined,
  handle: async (raise, envelope) => {
    const event = envelope.payload;
    if (event.type !== 'EmailReserved' || event.userName === undefined) return;
    const created = User.create({
      type: 'user.registered',
      userId: event.userId,
      email: event.email,
      name: event.userName,
    });
    await dispatchAwe(raise, dispatcher, created, asCausationMetadata(envelope));
  },
});
