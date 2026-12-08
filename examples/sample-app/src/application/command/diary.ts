// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/application/command/diary/*.kt
import { type Awe, type Command, createCommand } from '@ts-es/core';
import type { Diary } from '../../domain/model/diary/diary.ts';
import type { DiaryEvent } from '../../domain/model/diary/events.ts';
import type { Visibility } from '../../domain/model/diary/values.ts';

type DiaryFields = {
  readonly authorId: string;
  readonly title: string;
  readonly content: string;
  readonly visibility: Visibility;
};

export type CreateDiaryCommand = Command<'CreateDiary', Awe<Diary, DiaryEvent>> & DiaryFields;

/** 日記の更新。作者本人(`authorId`)だけが更新できる */
export type UpdateDiaryCommand = Command<'UpdateDiary', Awe<Diary, DiaryEvent>> &
  DiaryFields & { readonly diaryId: string };

export const createDiaryCommand = (init: DiaryFields) =>
  createCommand<CreateDiaryCommand>({ type: 'CreateDiary', ...init });

export const updateDiaryCommand = (init: DiaryFields & { readonly diaryId: string }) =>
  createCommand<UpdateDiaryCommand>({ type: 'UpdateDiary', ...init });
