// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/friendrequest/{FriendRequestId,FriendRequestStatus}.kt
import { type AggregateId, defineAggregateId } from '@ts-es/core';
import { z } from 'zod';

export const FriendRequestId = defineAggregateId('FriendRequestId');
export type FriendRequestId = AggregateId<'FriendRequestId'>;

export type FriendRequestStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED';

export const friendRequestIdSchema = z.string().transform(FriendRequestId.unsafeFrom);
