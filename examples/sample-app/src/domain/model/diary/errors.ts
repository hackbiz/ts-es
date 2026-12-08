// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/diary/DiaryError.kt
import type { UserId } from '../user/values.ts';
import type { DiaryId } from './values.ts';

export type DiaryNotFound = { readonly type: 'DiaryNotFound'; readonly diaryId: DiaryId };
export type DiaryAlreadyDeleted = {
  readonly type: 'DiaryAlreadyDeleted';
  readonly diaryId: DiaryId;
};
export type UnauthorizedDiaryAccess = {
  readonly type: 'UnauthorizedDiaryAccess';
  readonly diaryId: DiaryId;
  readonly userId: UserId;
};

export type DiaryError = DiaryNotFound | DiaryAlreadyDeleted | UnauthorizedDiaryAccess;
