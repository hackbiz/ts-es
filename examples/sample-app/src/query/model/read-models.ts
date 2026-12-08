// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/query/model/{UserReadModel,FriendReadModel,DiaryReadModel}.kt

export type UserReadModel = {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly bio: string;
  readonly isWithdrawn: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type FriendRequestReadModel = {
  readonly id: string;
  readonly fromUserId: string;
  readonly toUserId: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type FriendReadModel = {
  readonly userId: string;
  readonly friendId: string;
  readonly friendName: string;
  readonly since: Date;
};

export type DiaryReadModel = {
  readonly id: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly title: string;
  readonly content: string;
  readonly visibility: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};
