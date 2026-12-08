// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/query/service/UserQueryService.kt
// (呼び出し元の無い existsByEmail / findByEmail / findAll は移植しない)
import type { PostgresDatabase } from '@ts-es/postgres';
import type { UserReadModel } from '../model/read-models.ts';

export type UserQueryService = {
  findById(userId: string): Promise<UserReadModel | undefined>;
};

export function createUserQueryService(database: PostgresDatabase): UserQueryService {
  return {
    findById: async (userId) => {
      const [user] = await database.transaction((tx) =>
        tx.query<UserReadModel>(
          `SELECT id, email, name, bio, is_withdrawn AS "isWithdrawn",
                  created_at AS "createdAt", updated_at AS "updatedAt"
             FROM users WHERE id = $1`,
          [userId],
        ),
      );
      return user;
    },
  };
}
