// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/emailregistration/EmailRegistrationEvent.kt
import { defineEvent, type EventOf } from '@ts-es/core';
import { z } from 'zod';
import { emailSchema, userIdSchema, userNameSchema } from '../user/values.ts';
import { emailRegistrationIdSchema } from './values.ts';

/** userName はユーザー登録のときだけ持つ(メールアドレスの変更による予約では持たない) */
export const EmailReserved = defineEvent({
  type: 'EmailReserved',
  schema: z.object({
    registrationId: emailRegistrationIdSchema,
    email: emailSchema,
    userId: userIdSchema,
    userName: userNameSchema.optional(),
  }),
});
export type EmailReserved = EventOf<typeof EmailReserved>;

export const EmailReleased = defineEvent({
  type: 'EmailReleased',
  schema: z.object({
    registrationId: emailRegistrationIdSchema,
    email: emailSchema,
    previousUserId: userIdSchema,
  }),
});
export type EmailReleased = EventOf<typeof EmailReleased>;

export type EmailRegistrationEvent = EmailReserved | EmailReleased;

export const emailRegistrationEvents = [EmailReserved, EmailReleased];
