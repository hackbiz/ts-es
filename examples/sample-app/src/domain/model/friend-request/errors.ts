// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/friendrequest/FriendRequestError.kt
import type { UserId } from '../user/values.ts';
import type { FriendRequestId } from './values.ts';

export type TargetUserNotFound = { readonly type: 'TargetUserNotFound'; readonly userId: UserId };
export type FriendRequestNotFound = {
  readonly type: 'FriendRequestNotFound';
  readonly requestId: FriendRequestId;
};
export type AlreadyFriends = {
  readonly type: 'AlreadyFriends';
  readonly userId1: UserId;
  readonly userId2: UserId;
};
export type CannotSendRequestToSelf = {
  readonly type: 'CannotSendRequestToSelf';
  readonly userId: UserId;
};
export type PendingRequestExists = {
  readonly type: 'PendingRequestExists';
  readonly fromUserId: UserId;
  readonly toUserId: UserId;
};
export type InvalidFriendRequestState = {
  readonly type: 'InvalidFriendRequestState';
  readonly reason: string;
};

export type FriendRequestError =
  | TargetUserNotFound
  | FriendRequestNotFound
  | AlreadyFriends
  | CannotSendRequestToSelf
  | PendingRequestExists
  | InvalidFriendRequestState;
