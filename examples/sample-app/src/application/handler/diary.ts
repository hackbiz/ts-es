// 移植元:
// - sample-app/src/main/kotlin/com/oghrk/sample/application/handler/CreateDiaryCommandHandler.kt
// - sample-app/src/main/kotlin/com/oghrk/sample/application/handler/UpdateDiaryCommandHandler.kt
import {
  type CommandHandler,
  type EventSourcedRepository,
  ensure,
  ensureNotNull,
} from '@ts-es/core';
import { createDiary, type Diary, updateDiary } from '../../domain/model/diary/diary.ts';
import type { DiaryNotFound, UnauthorizedDiaryAccess } from '../../domain/model/diary/errors.ts';
import { DiaryContent, DiaryId, DiaryTitle } from '../../domain/model/diary/values.ts';
import { UserId } from '../../domain/model/user/values.ts';
import type { CreateDiaryCommand, UpdateDiaryCommand } from '../command/diary.ts';

export const createDiaryHandler: CommandHandler<CreateDiaryCommand> = (raise, command) =>
  createDiary(
    DiaryId.generate(),
    UserId.create(raise, command.authorId),
    DiaryTitle.create(raise, command.title),
    DiaryContent.create(raise, command.content),
    command.visibility,
  );

export const updateDiaryHandler =
  (diaries: EventSourcedRepository<Diary, DiaryId>): CommandHandler<UpdateDiaryCommand> =>
  async (raise, command) => {
    const diaryId = DiaryId.create(raise, command.diaryId);
    const authorId = UserId.create(raise, command.authorId);
    const diary = ensureNotNull(
      raise,
      await diaries.findById(raise, diaryId),
      (): DiaryNotFound => ({ type: 'DiaryNotFound', diaryId }),
    );
    ensure(
      raise,
      diary.authorId === authorId,
      (): UnauthorizedDiaryAccess => ({
        type: 'UnauthorizedDiaryAccess',
        diaryId,
        userId: authorId,
      }),
    );
    return updateDiary(
      raise,
      diary,
      DiaryTitle.create(raise, command.title),
      DiaryContent.create(raise, command.content),
      command.visibility,
    );
  };
