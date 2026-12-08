// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/application/command/friendrequest/*.kt
import { type Awe, type Command, createCommand } from '@ts-es/core';
import type { FriendRequestEvent } from '../../domain/model/friend-request/events.ts';
import type { FriendRequest } from '../../domain/model/friend-request/friend-request.ts';

export type SendFriendRequestCommand = Command<
  'SendFriendRequest',
  Awe<FriendRequest, FriendRequestEvent>
> & {
  readonly fromUserId: string;
  readonly toUserId: string;
};

export type AcceptFriendRequestCommand = Command<
  'AcceptFriendRequest',
  Awe<FriendRequest, FriendRequestEvent>
> & {
  readonly requestId: string;
  readonly acceptingUserId: string;
};

export const sendFriendRequestCommand = (init: {
  readonly fromUserId: string;
  readonly toUserId: string;
}) => createCommand<SendFriendRequestCommand>({ type: 'SendFriendRequest', ...init });

export const acceptFriendRequestCommand = (init: {
  readonly requestId: string;
  readonly acceptingUserId: string;
}) => createCommand<AcceptFriendRequestCommand>({ type: 'AcceptFriendRequest', ...init });
