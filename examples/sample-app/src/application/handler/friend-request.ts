// 移植元:
// - sample-app/src/main/kotlin/com/oghrk/sample/application/handler/SendFriendRequestCommandHandler.kt
// - sample-app/src/main/kotlin/com/oghrk/sample/application/handler/AcceptFriendRequestCommandHandler.kt
import {
  type CommandHandler,
  type EventSourcedRepository,
  ensure,
  ensureNotNull,
} from '@ts-es/core';
import type {
  FriendRequestNotFound,
  InvalidFriendRequestState,
} from '../../domain/model/friend-request/errors.ts';
import {
  acceptFriendRequest,
  type FriendRequest,
} from '../../domain/model/friend-request/friend-request.ts';
import { FriendRequestId } from '../../domain/model/friend-request/values.ts';
import { UserId } from '../../domain/model/user/values.ts';
import type { FriendRequestService } from '../../domain/service/friend-request-service.ts';
import type {
  AcceptFriendRequestCommand,
  SendFriendRequestCommand,
} from '../command/friend-request.ts';

export const sendFriendRequestHandler =
  (friendRequestService: FriendRequestService): CommandHandler<SendFriendRequestCommand> =>
  (raise, command) =>
    friendRequestService.sendRequest(
      raise,
      UserId.create(raise, command.fromUserId),
      UserId.create(raise, command.toUserId),
    );

export const acceptFriendRequestHandler =
  (
    friendRequests: EventSourcedRepository<FriendRequest, FriendRequestId>,
  ): CommandHandler<AcceptFriendRequestCommand> =>
  async (raise, command) => {
    const requestId = FriendRequestId.create(raise, command.requestId);
    const acceptingUserId = UserId.create(raise, command.acceptingUserId);
    const request = ensureNotNull(
      raise,
      await friendRequests.findById(raise, requestId),
      (): FriendRequestNotFound => ({ type: 'FriendRequestNotFound', requestId }),
    );
    ensure(
      raise,
      request.toUserId === acceptingUserId,
      (): InvalidFriendRequestState => ({
        type: 'InvalidFriendRequestState',
        reason: 'Only the recipient can accept the request',
      }),
    );
    return acceptFriendRequest(raise, request);
  };
