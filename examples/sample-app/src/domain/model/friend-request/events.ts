// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/friendrequest/FriendRequestEvent.kt
import { defineEvent, type EventOf } from '@ts-es/core';
import { z } from 'zod';
import { userIdSchema } from '../user/values.ts';
import { friendRequestIdSchema } from './values.ts';

const payload = z.object({
  requestId: friendRequestIdSchema,
  fromUserId: userIdSchema,
  toUserId: userIdSchema,
});

export const FriendRequestSent = defineEvent({ type: 'FriendRequestSent', schema: payload });
export type FriendRequestSent = EventOf<typeof FriendRequestSent>;

export const FriendRequestAccepted = defineEvent({
  type: 'FriendRequestAccepted',
  schema: payload,
});
export type FriendRequestAccepted = EventOf<typeof FriendRequestAccepted>;

export const FriendRequestRejected = defineEvent({
  type: 'FriendRequestRejected',
  schema: payload,
});
export type FriendRequestRejected = EventOf<typeof FriendRequestRejected>;

export type FriendRequestEvent = FriendRequestSent | FriendRequestAccepted | FriendRequestRejected;

export const friendRequestEvents = [
  FriendRequestSent,
  FriendRequestAccepted,
  FriendRequestRejected,
];
