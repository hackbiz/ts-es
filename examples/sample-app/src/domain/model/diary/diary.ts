// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/diary/Diary.kt
import { type Aggregate, type Awe, defineAggregate, ensure, type Raise } from '@ts-es/core';
import type { UserId } from '../user/values.ts';
import type { DiaryAlreadyDeleted } from './errors.ts';
import type { DiaryCreated, DiaryDeleted, DiaryEvent, DiaryUpdated } from './events.ts';
import type { DiaryContent, DiaryId, DiaryTitle, Visibility } from './values.ts';

type DiaryState = {
  readonly id: DiaryId;
  readonly authorId: UserId;
  readonly title: DiaryTitle;
  readonly content: DiaryContent;
  readonly visibility: Visibility;
  readonly isDeleted: boolean;
};

export const Diary = defineAggregate({
  type: 'Diary',
  initial: {
    event: 'DiaryCreated',
    create: (event: DiaryCreated): DiaryState => ({
      id: event.diaryId,
      authorId: event.authorId,
      title: event.title,
      content: event.content,
      visibility: event.visibility,
      isDeleted: false,
    }),
  },
  evolve: (state: DiaryState, event: DiaryUpdated | DiaryDeleted): DiaryState => {
    switch (event.type) {
      case 'DiaryUpdated':
        return {
          ...state,
          title: event.title,
          content: event.content,
          visibility: event.visibility,
        };
      case 'DiaryDeleted':
        return { ...state, isDeleted: true };
    }
  },
});
export type Diary = Aggregate<DiaryState>;

/** 日記を作る */
export const createDiary = (
  id: DiaryId,
  authorId: UserId,
  title: DiaryTitle,
  content: DiaryContent,
  visibility: Visibility,
): Awe<Diary, DiaryEvent> =>
  Diary.create({ type: 'DiaryCreated', diaryId: id, authorId, title, content, visibility });

/** 日記を更新する。削除済みなら DiaryAlreadyDeleted */
export const updateDiary = (
  raise: Raise<DiaryAlreadyDeleted>,
  diary: Diary,
  title: DiaryTitle,
  content: DiaryContent,
  visibility: Visibility,
): Awe<Diary, DiaryEvent> => {
  ensure(raise, !diary.isDeleted, () => ({ type: 'DiaryAlreadyDeleted', diaryId: diary.id }));
  return Diary.emit(diary, { type: 'DiaryUpdated', diaryId: diary.id, title, content, visibility });
};

/** 日記を削除する。削除済みなら DiaryAlreadyDeleted */
export const deleteDiary = (
  raise: Raise<DiaryAlreadyDeleted>,
  diary: Diary,
): Awe<Diary, DiaryEvent> => {
  ensure(raise, !diary.isDeleted, () => ({ type: 'DiaryAlreadyDeleted', diaryId: diary.id }));
  return Diary.emit(diary, { type: 'DiaryDeleted', diaryId: diary.id });
};
