// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/diary/DiaryEvent.kt
import { defineEvent, type EventOf } from '@ts-es/core';
import { z } from 'zod';
import { userIdSchema } from '../user/values.ts';
import { diaryContentSchema, diaryIdSchema, diaryTitleSchema, visibilitySchema } from './values.ts';

export const DiaryCreated = defineEvent({
  type: 'DiaryCreated',
  schema: z.object({
    diaryId: diaryIdSchema,
    authorId: userIdSchema,
    title: diaryTitleSchema,
    content: diaryContentSchema,
    visibility: visibilitySchema,
  }),
});
export type DiaryCreated = EventOf<typeof DiaryCreated>;

export const DiaryUpdated = defineEvent({
  type: 'DiaryUpdated',
  schema: z.object({
    diaryId: diaryIdSchema,
    title: diaryTitleSchema,
    content: diaryContentSchema,
    visibility: visibilitySchema,
  }),
});
export type DiaryUpdated = EventOf<typeof DiaryUpdated>;

export const DiaryDeleted = defineEvent({
  type: 'DiaryDeleted',
  schema: z.object({ diaryId: diaryIdSchema }),
});
export type DiaryDeleted = EventOf<typeof DiaryDeleted>;

export type DiaryEvent = DiaryCreated | DiaryUpdated | DiaryDeleted;

export const diaryEvents = [DiaryCreated, DiaryUpdated, DiaryDeleted];
