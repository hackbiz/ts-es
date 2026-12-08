// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/friendrequest/FriendRequest.kt
import { type Aggregate, type Awe, defineAggregate, ensure, type Raise } from '@ts-es/core';
import type { UserId } from '../user/values.ts';
import type { InvalidFriendRequestState } from './errors.ts';
import type {
  FriendRequestAccepted,
  FriendRequestEvent,
  FriendRequestRejected,
  FriendRequestSent,
} from './events.ts';
import type { FriendRequestId, FriendRequestStatus } from './values.ts';

type FriendRequestState = {
  readonly id: FriendRequestId;
  readonly fromUserId: UserId;
  readonly toUserId: UserId;
  readonly status: FriendRequestStatus;
};

export const FriendRequest = defineAggregate({
  type: 'FriendRequest',
  initial: {
    event: 'FriendRequestSent',
    create: (event: FriendRequestSent): FriendRequestState => ({
      id: event.requestId,
      fromUserId: event.fromUserId,
      toUserId: event.toUserId,
      status: 'PENDING',
    }),
  },
  evolve: (
    state: FriendRequestState,
    event: FriendRequestAccepted | FriendRequestRejected,
  ): FriendRequestState => {
    switch (event.type) {
      case 'FriendRequestAccepted':
        return { ...state, status: 'ACCEPTED' };
      case 'FriendRequestRejected':
        return { ...state, status: 'REJECTED' };
    }
  },
});
export type FriendRequest = Aggregate<FriendRequestState>;

/** 友達申請を送る */
export const sendFriendRequest = (
  id: FriendRequestId,
  fromUserId: UserId,
  toUserId: UserId,
): Awe<FriendRequest, FriendRequestEvent> =>
  FriendRequest.create({ type: 'FriendRequestSent', requestId: id, fromUserId, toUserId });

/** 承認待ちの申請を承認する */
export const acceptFriendRequest = (
  raise: Raise<InvalidFriendRequestState>,
  request: FriendRequest,
): Awe<FriendRequest, FriendRequestEvent> => {
  ensure(raise, request.status === 'PENDING', () => ({
    type: 'InvalidFriendRequestState',
    reason: 'Cannot accept a request that is not pending',
  }));
  return FriendRequest.emit(request, {
    type: 'FriendRequestAccepted',
    requestId: request.id,
    fromUserId: request.fromUserId,
    toUserId: request.toUserId,
  });
};

/** 承認待ちの申請を拒否する */
export const rejectFriendRequest = (
  raise: Raise<InvalidFriendRequestState>,
  request: FriendRequest,
): Awe<FriendRequest, FriendRequestEvent> => {
  ensure(raise, request.status === 'PENDING', () => ({
    type: 'InvalidFriendRequestState',
    reason: 'Cannot reject a request that is not pending',
  }));
  return FriendRequest.emit(request, {
    type: 'FriendRequestRejected',
    requestId: request.id,
    fromUserId: request.fromUserId,
    toUserId: request.toUserId,
  });
};
