// 移植元: sample-app/src/test/kotlin/com/oghrk/sample/domain/model/diary/DiaryTest.kt
import { either } from '@ts-es/core';
import { aggregateFixture } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  createDiary,
  Diary,
  deleteDiary,
  updateDiary,
} from '../../src/domain/model/diary/diary.ts';
import type { DiaryAlreadyDeleted } from '../../src/domain/model/diary/errors.ts';
import type { DiaryCreated } from '../../src/domain/model/diary/events.ts';
import { DiaryContent, DiaryId, DiaryTitle } from '../../src/domain/model/diary/values.ts';
import { UserId } from '../../src/domain/model/user/values.ts';

describe('Diary', () => {
  const { given, givenNothing } = aggregateFixture(Diary.reconstitute);

  const diaryId = DiaryId.generate();
  const authorId = UserId.generate();
  const title = DiaryTitle.unsafeFrom('My Diary');
  const content = DiaryContent.unsafeFrom('Content of my diary');
  const created = (visibility: DiaryCreated['visibility']): DiaryCreated => ({
    type: 'DiaryCreated',
    diaryId,
    authorId,
    title,
    content,
    visibility,
  });

  describe('createDiary', () => {
    it('DiaryCreated を発行して日記を作る', () => {
      givenNothing()
        .whenCreate(() => createDiary(diaryId, authorId, title, content, 'PUBLIC'))
        .thenEvents(({ single }) => {
          single('DiaryCreated', (event) => {
            expect(event.diaryId).toBe(diaryId);
            expect(event.authorId).toBe(authorId);
            expect(event.title).toBe(title);
            expect(event.content).toBe(content);
            expect(event.visibility).toBe('PUBLIC');
          });
        })
        .thenState((diary) => {
          expect(diary.id).toBe(diaryId);
          expect(diary.authorId).toBe(authorId);
          expect(diary.title).toBe(title);
          expect(diary.content).toBe(content);
          expect(diary.visibility).toBe('PUBLIC');
          expect(diary.isDeleted).toBe(false);
          expect(diary.version).toBe(1);
        });
    });
  });

  describe('updateDiary', () => {
    it('日記を更新して DiaryUpdated を発行する', () => {
      const newTitle = DiaryTitle.unsafeFrom('Updated Title');
      const newContent = DiaryContent.unsafeFrom('Updated Content');

      given(created('PRIVATE'))
        .whenCommand((raise, diary) =>
          updateDiary(raise, diary, newTitle, newContent, 'FRIENDS_ONLY'),
        )
        .thenEvents(({ single }) => {
          single('DiaryUpdated', (event) => {
            expect(event.title).toBe(newTitle);
            expect(event.content).toBe(newContent);
            expect(event.visibility).toBe('FRIENDS_ONLY');
          });
        })
        .thenState((diary) => {
          expect(diary.title).toBe(newTitle);
          expect(diary.content).toBe(newContent);
          expect(diary.visibility).toBe('FRIENDS_ONLY');
          expect(diary.version).toBe(2);
        });
    });

    it('削除済みの日記は更新できない', () => {
      given(created('PUBLIC'), { type: 'DiaryDeleted', diaryId })
        .whenCommand((raise, diary) =>
          updateDiary(
            raise,
            diary,
            DiaryTitle.unsafeFrom('New Title'),
            DiaryContent.unsafeFrom('New Content'),
            'PUBLIC',
          ),
        )
        .thenError<DiaryAlreadyDeleted>('DiaryAlreadyDeleted', (error) =>
          expect(error.diaryId).toBe(diaryId),
        );
    });
  });

  describe('deleteDiary', () => {
    it('日記を削除して DiaryDeleted を発行する', () => {
      given(created('PUBLIC'))
        .whenCommand((raise, diary) => deleteDiary(raise, diary))
        .thenEvents(({ single }) => {
          single('DiaryDeleted', (event) => expect(event.diaryId).toBe(diaryId));
        })
        .thenState((diary) => {
          expect(diary.isDeleted).toBe(true);
          expect(diary.version).toBe(2);
        });
    });

    it('削除済みの日記は削除できない', () => {
      given(created('PUBLIC'), { type: 'DiaryDeleted', diaryId })
        .whenCommand((raise, diary) => deleteDiary(raise, diary))
        .thenError<DiaryAlreadyDeleted>('DiaryAlreadyDeleted');
    });
  });

  describe('DiaryTitle.create', () => {
    it('正しいタイトルを作成できる', () => {
      expect(either((raise) => DiaryTitle.create(raise, 'Valid Title')).ok).toBe(true);
    });

    it('空のタイトルを拒否する', () => {
      expect(either((raise) => DiaryTitle.create(raise, '')).ok).toBe(false);
    });

    it('長すぎるタイトルを拒否する', () => {
      expect(either((raise) => DiaryTitle.create(raise, 'a'.repeat(101))).ok).toBe(false);
    });
  });
});
