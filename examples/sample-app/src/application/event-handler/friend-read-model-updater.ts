// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/application/event/handler/FriendReadModelUpdater.kt
import { type EventHandler, eventHandler } from '@ts-es/core';
import type { PostgresDatabase } from '@ts-es/postgres';
import type { FriendRequestEvent } from '../../domain/model/friend-request/events.ts';
import { orderUserIds } from '../../query/service/friend-query-service.ts';

/** 友達申請と友達関係の Read Model を更新する同期ハンドラー */
export const friendReadModelUpdater = (
  database: PostgresDatabase,
): EventHandler<FriendRequestEvent> =>
  eventHandler<FriendRequestEvent>(({ on, onEvent }) => {
    on('FriendRequestSent', async (_raise, event, envelope) => {
      await database.transaction((tx) =>
        tx.query(
          `INSERT INTO friend_requests (id, from_user_id, to_user_id, status, created_at, updated_at)
           VALUES ($1, $2, $3, 'PENDING', $4, $4)`,
          [event.requestId, event.fromUserId, event.toUserId, envelope.occurredAt],
        ),
      );
    });
    on('FriendRequestAccepted', async (_raise, event, envelope) => {
      await database.transaction(async (tx) => {
        await tx.query(
          "UPDATE friend_requests SET status = 'ACCEPTED', updated_at = $2 WHERE id = $1",
          [event.requestId, new Date()],
        );
        await tx.query(
          'INSERT INTO friendships (user_id_1, user_id_2, created_at) VALUES ($1, $2, $3)',
          [...orderUserIds(event.fromUserId, event.toUserId), envelope.occurredAt],
        );
      });
    });
    onEvent('FriendRequestRejected', async (_raise, event) => {
      await database.transaction((tx) =>
        tx.query("UPDATE friend_requests SET status = 'REJECTED', updated_at = $2 WHERE id = $1", [
          event.requestId,
          new Date(),
        ]),
      );
    });
  });
