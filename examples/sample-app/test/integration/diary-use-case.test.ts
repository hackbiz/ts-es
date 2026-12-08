// 移植元: sample-app/src/test/kotlin/com/oghrk/sample/integration/DiaryUseCaseTest.kt
import { either } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import { createDiaryCommand, updateDiaryCommand } from '../../src/application/command/diary.ts';
import { dispatchOk, registerUser, useSampleApp } from '../support/sample-app.ts';

describe.runIf(await dockerTestsEnabled())('日記の作成と更新のシナリオ', () => {
  const { sampleApp } = useSampleApp();

  it('日記を作成して更新する', async () => {
    const app = sampleApp();
    const userId = await registerUser(app, 'diary@example.com', 'Diary Author');

    // 日記を作成する
    const created = await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        createDiaryCommand({
          authorId: userId,
          title: 'My First Diary',
          content: 'This is my first diary entry.',
          visibility: 'PUBLIC',
        }),
      ),
    );
    const diaryId = created.aggregate.id;
    expect(await app.queries.diaries.findById(diaryId)).toMatchObject({
      title: 'My First Diary',
      content: 'This is my first diary entry.',
      visibility: 'PUBLIC',
      authorName: 'Diary Author',
    });

    // 日記を更新する
    await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        updateDiaryCommand({
          diaryId,
          authorId: userId,
          title: 'Updated Diary Title',
          content: 'Updated content.',
          visibility: 'FRIENDS_ONLY',
        }),
      ),
    );
    expect(await app.queries.diaries.findById(diaryId)).toMatchObject({
      title: 'Updated Diary Title',
      content: 'Updated content.',
      visibility: 'FRIENDS_ONLY',
    });
  });

  it('作者以外は日記を更新できない', async () => {
    const app = sampleApp();
    const authorId = await registerUser(app, 'author1@example.com', 'Author');
    const otherId = await registerUser(app, 'other1@example.com', 'Other');
    const created = await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        createDiaryCommand({ authorId, title: 'Mine', content: '', visibility: 'PUBLIC' }),
      ),
    );

    const result = await either((raise) =>
      app.commandBus.dispatch(
        raise,
        updateDiaryCommand({
          diaryId: created.aggregate.id,
          authorId: otherId,
          title: 'Hijacked',
          content: '',
          visibility: 'PUBLIC',
        }),
      ),
    );
    expect(result).toMatchObject({ ok: false, error: { type: 'UnauthorizedDiaryAccess' } });
  });

  it('友達でないユーザーには公開の日記だけが見える', async () => {
    const app = sampleApp();
    const authorId = await registerUser(app, 'author@example.com', 'Author');
    const viewerId = await registerUser(app, 'viewer@example.com', 'Viewer');

    // 公開範囲の異なる日記を作る
    for (const [title, visibility] of [
      ['Public Diary', 'PUBLIC'],
      ['Friends Only Diary', 'FRIENDS_ONLY'],
      ['Private Diary', 'PRIVATE'],
    ] satisfies [string, 'PUBLIC' | 'FRIENDS_ONLY' | 'PRIVATE'][]) {
      await dispatchOk((raise) =>
        app.commandBus.dispatch(
          raise,
          createDiaryCommand({ authorId, title, content: `${title}.`, visibility }),
        ),
      );
    }

    const visibleDiaries = await app.queries.diaries.findVisibleDiariesForUser(viewerId);
    expect(visibleDiaries.map((diary) => diary.title)).toEqual(['Public Diary']);

    const authorDiaries = await app.queries.diaries.findVisibleDiariesForUser(authorId);
    expect(authorDiaries).toHaveLength(3);
  });
});
