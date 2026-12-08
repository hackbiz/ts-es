// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/user/UserEvent.kt
import { defineEvent, type EventOf } from '@ts-es/core';
import { z } from 'zod';
import { bioSchema, emailSchema, userIdSchema, userNameSchema } from './values.ts';

// type で永続化識別子を決める(リネーム耐性のショーケース)。
// イベントの定義名を変えても、保存済みイベントは "user.registered" のまま読める
export const UserRegistered = defineEvent({
  type: 'user.registered',
  schema: z.object({ userId: userIdSchema, email: emailSchema, name: userNameSchema }),
});
export type UserRegistered = EventOf<typeof UserRegistered>;

export const UserInfoUpdated = defineEvent({
  type: 'UserInfoUpdated',
  schema: z.object({ userId: userIdSchema, name: userNameSchema, bio: bioSchema }),
});
export type UserInfoUpdated = EventOf<typeof UserInfoUpdated>;

export const UserEmailChanged = defineEvent({
  type: 'UserEmailChanged',
  schema: z.object({ userId: userIdSchema, oldEmail: emailSchema, newEmail: emailSchema }),
});
export type UserEmailChanged = EventOf<typeof UserEmailChanged>;

export const UserWithdrawn = defineEvent({
  type: 'UserWithdrawn',
  schema: z.object({ userId: userIdSchema, email: emailSchema }),
});
export type UserWithdrawn = EventOf<typeof UserWithdrawn>;

export type UserEvent = UserRegistered | UserInfoUpdated | UserEmailChanged | UserWithdrawn;

export const userEvents = [UserRegistered, UserInfoUpdated, UserEmailChanged, UserWithdrawn];
