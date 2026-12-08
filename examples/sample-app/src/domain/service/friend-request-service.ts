// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/service/FriendRequestService.kt
import { type Awe, type DomainError, ensure, type Raise } from '@ts-es/core';
import type { FriendRequestEvent } from '../model/friend-request/events.ts';
import { type FriendRequest, sendFriendRequest } from '../model/friend-request/friend-request.ts';
import { FriendRequestId } from '../model/friend-request/values.ts';
import type { UserId } from '../model/user/values.ts';

/**
 * 友達申請の判定に使う Read Model の参照(クエリインターフェース)
 *
 * ドメインサービスはリポジトリやクエリサービスの実装に依存せず、必要な問い合わせだけを宣言する。
 */
export type FriendRequestQueries = {
  readonly users: { findById(userId: UserId): Promise<object | undefined> };
  readonly friends: {
    existsAcceptedBetween(userId1: UserId, userId2: UserId): Promise<boolean>;
    existsPendingBetween(userId1: UserId, userId2: UserId): Promise<boolean>;
  };
};

export type FriendRequestService = {
  /**
   * 友達申請を送る
   *
   * 自分自身・存在しないユーザー・既に友達のユーザー・承認待ちの申請がある(どちら向きでも)ユーザーには送れない。
   */
  sendRequest(
    raise: Raise<DomainError>,
    fromUserId: UserId,
    toUserId: UserId,
  ): Promise<Awe<FriendRequest, FriendRequestEvent>>;
};

export function createFriendRequestService(queries: FriendRequestQueries): FriendRequestService {
  const { users, friends } = queries;
  return {
    sendRequest: async (raise, fromUserId, toUserId) => {
      ensure(raise, fromUserId !== toUserId, () => ({
        type: 'CannotSendRequestToSelf',
        userId: fromUserId,
      }));
      ensure(raise, (await users.findById(toUserId)) !== undefined, () => ({
        type: 'TargetUserNotFound',
        userId: toUserId,
      }));
      ensure(raise, !(await friends.existsAcceptedBetween(fromUserId, toUserId)), () => ({
        type: 'AlreadyFriends',
        userId1: fromUserId,
        userId2: toUserId,
      }));
      ensure(raise, !(await friends.existsPendingBetween(fromUserId, toUserId)), () => ({
        type: 'PendingRequestExists',
        fromUserId,
        toUserId,
      }));
      return sendFriendRequest(FriendRequestId.generate(), fromUserId, toUserId);
    },
  };
}
