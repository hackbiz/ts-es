// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/query/service/DiaryQueryService.kt
// (呼び出し元の無い findByAuthorId / findPublicDiaries は移植しない)
import type { PostgresDatabase } from '@ts-es/postgres';
import type { DiaryReadModel } from '../model/read-models.ts';
import type { FriendQueryService } from './friend-query-service.ts';

export type DiaryQueryService = {
  /** 削除されていない日記を取得する */
  findById(diaryId: string): Promise<DiaryReadModel | undefined>;
  /** 閲覧者が見られる日記(公開・自分の日記・友達の FRIENDS_ONLY の日記) */
  findVisibleDiariesForUser(viewerId: string): Promise<readonly DiaryReadModel[]>;
};

/** 作者の名前を付けて読む(作者が Read Model に無い日記は返さない) */
const SELECT_DIARIES = `
  SELECT d.id, d.author_id AS "authorId", u.name AS "authorName", d.title, d.content,
         d.visibility, d.created_at AS "createdAt", d.updated_at AS "updatedAt"
    FROM diaries d
    JOIN users u ON u.id = d.author_id
   WHERE NOT d.is_deleted`;

export function createDiaryQueryService(
  database: PostgresDatabase,
  friendQueryService: Pick<FriendQueryService, 'areFriends'>,
): DiaryQueryService {
  const canView = async (diary: DiaryReadModel, viewerId: string) => {
    switch (diary.visibility) {
      case 'PUBLIC':
        return true;
      case 'PRIVATE':
        return diary.authorId === viewerId;
      case 'FRIENDS_ONLY':
        return (
          diary.authorId === viewerId ||
          (await friendQueryService.areFriends(diary.authorId, viewerId))
        );
      default:
        return false;
    }
  };

  return {
    findById: async (diaryId) => {
      const [diary] = await database.transaction((tx) =>
        tx.query<DiaryReadModel>(`${SELECT_DIARIES} AND d.id = $1`, [diaryId]),
      );
      return diary;
    },
    findVisibleDiariesForUser: async (viewerId) => {
      const diaries = await database.transaction((tx) =>
        tx.query<DiaryReadModel>(`${SELECT_DIARIES} ORDER BY d.created_at, d.id`),
      );
      const visible = await Promise.all(diaries.map((diary) => canView(diary, viewerId)));
      return diaries.filter((_, index) => visible[index]);
    },
  };
}
