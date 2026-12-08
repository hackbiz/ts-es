// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/application/event/handler/UserReadModelUpdater.kt
import { type EventHandler, eventHandler } from '@ts-es/core';
import type { PostgresDatabase } from '@ts-es/postgres';
import type { UserEvent } from '../../domain/model/user/events.ts';

/**
 * ユーザーの Read Model を更新する同期ハンドラー
 *
 * イベントの保存と同じトランザクションで呼ばれる(`database.transaction` は進行中のトランザクションに参加する)。
 */
export const userReadModelUpdater = (database: PostgresDatabase): EventHandler<UserEvent> =>
  eventHandler<UserEvent>(({ on, onEvent }) => {
    on('user.registered', async (_raise, event, envelope) => {
      await database.transaction((tx) =>
        tx.query(
          `INSERT INTO users (id, email, name, bio, is_withdrawn, created_at, updated_at)
           VALUES ($1, $2, $3, '', FALSE, $4, $4)`,
          [event.userId, event.email, event.name, envelope.occurredAt],
        ),
      );
    });
    onEvent('UserInfoUpdated', async (_raise, event) => {
      await database.transaction((tx) =>
        tx.query('UPDATE users SET name = $2, bio = $3, updated_at = $4 WHERE id = $1', [
          event.userId,
          event.name,
          event.bio,
          new Date(),
        ]),
      );
    });
    onEvent('UserEmailChanged', async (_raise, event) => {
      await database.transaction((tx) =>
        tx.query('UPDATE users SET email = $2, updated_at = $3 WHERE id = $1', [
          event.userId,
          event.newEmail,
          new Date(),
        ]),
      );
    });
    onEvent('UserWithdrawn', async (_raise, event) => {
      // メールアドレスの一意インデックスを空けて、同じアドレスで登録し直せるようにする
      await database.transaction((tx) =>
        tx.query(
          'UPDATE users SET email = $2, is_withdrawn = TRUE, updated_at = $3 WHERE id = $1',
          [event.userId, `withdrawn_${event.userId}@deleted`, new Date()],
        ),
      );
    });
  });
