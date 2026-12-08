// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/query/service/FriendQueryService.kt
import type { PostgresDatabase } from '@ts-es/postgres';
import type { FriendReadModel, FriendRequestReadModel } from '../model/read-models.ts';

export type FriendQueryService = {
  /** 2 人の間に(どちら向きでも)承認待ちの友達申請があるか */
  existsPendingBetween(userId1: string, userId2: string): Promise<boolean>;
  /** 2 人が友達か(existsAcceptedBetween と同じ) */
  existsAcceptedBetween(userId1: string, userId2: string): Promise<boolean>;
  /** ユーザーが受け取った承認待ちの友達申請 */
  findPendingRequestsForUser(userId: string): Promise<readonly FriendRequestReadModel[]>;
  /** ユーザーの友達 */
  findFriendsForUser(userId: string): Promise<readonly FriendReadModel[]>;
  areFriends(userId1: string, userId2: string): Promise<boolean>;
};

/** 友達関係は (小さい ID, 大きい ID) の順で保存する */
export const orderUserIds = (id1: string, id2: string): readonly [string, string] =>
  id1 < id2 ? [id1, id2] : [id2, id1];

export function createFriendQueryService(database: PostgresDatabase): FriendQueryService {
  const exists = async (sql: string, values: readonly unknown[]) => {
    const rows = await database.transaction((tx) =>
      tx.query<{ exists: boolean }>(`SELECT EXISTS (${sql}) AS "exists"`, values),
    );
    return rows[0]?.exists === true;
  };

  const areFriends = (userId1: string, userId2: string) =>
    exists(
      'SELECT 1 FROM friendships WHERE user_id_1 = $1 AND user_id_2 = $2',
      orderUserIds(userId1, userId2),
    );

  return {
    existsPendingBetween: (userId1, userId2) =>
      exists(
        `SELECT 1 FROM friend_requests
          WHERE status = 'PENDING'
            AND ((from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1))`,
        [userId1, userId2],
      ),
    existsAcceptedBetween: areFriends,
    findPendingRequestsForUser: (userId) =>
      database.transaction((tx) =>
        tx.query<FriendRequestReadModel>(
          `SELECT id, from_user_id AS "fromUserId", to_user_id AS "toUserId", status,
                  created_at AS "createdAt", updated_at AS "updatedAt"
             FROM friend_requests
            WHERE to_user_id = $1 AND status = 'PENDING'`,
          [userId],
        ),
      ),
    findFriendsForUser: (userId) =>
      database.transaction((tx) =>
        tx.query<FriendReadModel>(
          `SELECT $1::VARCHAR AS "userId", u.id AS "friendId", u.name AS "friendName",
                  f.created_at AS "since"
             FROM friendships f
             JOIN users u ON u.id = CASE WHEN f.user_id_1 = $1 THEN f.user_id_2 ELSE f.user_id_1 END
            WHERE f.user_id_1 = $1 OR f.user_id_2 = $1`,
          [userId],
        ),
      ),
    areFriends,
  };
}
