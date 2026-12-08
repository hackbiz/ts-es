// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/diary/{DiaryId,DiaryTitle,DiaryContent,Visibility}.kt
import { type AggregateId, defineAggregateId, stringValue, type Value } from '@ts-es/core';
import { z } from 'zod';

export const DiaryId = defineAggregateId('DiaryId');
export type DiaryId = AggregateId<'DiaryId'>;

export const DiaryTitle = stringValue('DiaryTitle', {
  minLength: 1,
  maxLength: 100,
  notBlank: true,
  trim: true,
});
export type DiaryTitle = Value<'DiaryTitle', string>;

export const DiaryContent = stringValue('DiaryContent', { maxLength: 10000, empty: true });
export type DiaryContent = Value<'DiaryContent', string>;

/** 公開範囲 */
export const visibilitySchema = z.enum(['PUBLIC', 'FRIENDS_ONLY', 'PRIVATE']);
export type Visibility = z.infer<typeof visibilitySchema>;

export const diaryIdSchema = z.string().transform(DiaryId.unsafeFrom);
export const diaryTitleSchema = z.string().transform(DiaryTitle.unsafeFrom);
export const diaryContentSchema = z.string().transform(DiaryContent.unsafeFrom);
