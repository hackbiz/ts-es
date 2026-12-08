// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/application/event/handler/DiaryReadModelUpdater.kt
import { type EventHandler, eventHandler } from '@ts-es/core';
import type { PostgresDatabase } from '@ts-es/postgres';
import type { DiaryEvent } from '../../domain/model/diary/events.ts';

/** 日記の Read Model を更新する同期ハンドラー */
export const diaryReadModelUpdater = (database: PostgresDatabase): EventHandler<DiaryEvent> =>
  eventHandler<DiaryEvent>(({ on, onEvent }) => {
    on('DiaryCreated', async (_raise, event, envelope) => {
      await database.transaction((tx) =>
        tx.query(
          `INSERT INTO diaries
             (id, author_id, title, content, visibility, is_deleted, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, FALSE, $6, $6)`,
          [
            event.diaryId,
            event.authorId,
            event.title,
            event.content,
            event.visibility,
            envelope.occurredAt,
          ],
        ),
      );
    });
    onEvent('DiaryUpdated', async (_raise, event) => {
      await database.transaction((tx) =>
        tx.query(
          `UPDATE diaries SET title = $2, content = $3, visibility = $4, updated_at = $5
            WHERE id = $1`,
          [event.diaryId, event.title, event.content, event.visibility, new Date()],
        ),
      );
    });
    onEvent('DiaryDeleted', async (_raise, event) => {
      await database.transaction((tx) =>
        tx.query('UPDATE diaries SET is_deleted = TRUE, updated_at = $2 WHERE id = $1', [
          event.diaryId,
          new Date(),
        ]),
      );
    });
  });
