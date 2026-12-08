// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/user/{UserId,Email,UserName,Bio}.kt
import { type AggregateId, defineAggregateId, stringValue, type Value } from '@ts-es/core';
import { z } from 'zod';

export const UserId = defineAggregateId('UserId');
export type UserId = AggregateId<'UserId'>;

export const Email = stringValue('Email', {
  pattern: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,6}',
});
export type Email = Value<'Email', string>;

export const UserName = stringValue('UserName', { minLength: 1, maxLength: 50 });
export type UserName = Value<'UserName', string>;

export const Bio = stringValue('Bio', { empty: true });
export type Bio = Value<'Bio', string>;

/** イベントのスキーマ: 保存済みの値は検証済みなので unsafeFrom で復元する */
export const userIdSchema = z.string().transform(UserId.unsafeFrom);
export const emailSchema = z.string().transform(Email.unsafeFrom);
export const userNameSchema = z.string().transform(UserName.unsafeFrom);
export const bioSchema = z.string().transform(Bio.unsafeFrom);
