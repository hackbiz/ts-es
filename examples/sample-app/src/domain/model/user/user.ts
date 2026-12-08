// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/user/User.kt
import { type Aggregate, type Awe, defineAggregate, ensure, type Raise } from '@ts-es/core';
import type { UserAlreadyWithdrawn } from './errors.ts';
import type {
  UserEmailChanged,
  UserEvent,
  UserInfoUpdated,
  UserRegistered,
  UserWithdrawn,
} from './events.ts';
import { Bio, type Email, type UserId, type UserName } from './values.ts';

type UserState = {
  readonly id: UserId;
  readonly email: Email;
  readonly name: UserName;
  readonly bio: Bio;
  readonly isWithdrawn: boolean;
};

export const User = defineAggregate({
  type: 'User',
  initial: {
    event: 'user.registered',
    create: (event: UserRegistered): UserState => ({
      id: event.userId,
      email: event.email,
      name: event.name,
      bio: Bio.empty(),
      isWithdrawn: false,
    }),
  },
  evolve: (
    state: UserState,
    event: UserInfoUpdated | UserEmailChanged | UserWithdrawn,
  ): UserState => {
    switch (event.type) {
      case 'UserInfoUpdated':
        return { ...state, name: event.name, bio: event.bio };
      case 'UserEmailChanged':
        return { ...state, email: event.newEmail };
      case 'UserWithdrawn':
        return { ...state, isWithdrawn: true };
    }
  },
});
export type User = Aggregate<UserState>;

/** 名前と自己紹介を更新する */
export const updateInfo = (user: User, name: UserName, bio: Bio): Awe<User, UserEvent> =>
  User.emit(user, { type: 'UserInfoUpdated', userId: user.id, name, bio });

/** メールアドレスを変更する(新しいアドレスの予約と古いアドレスの解放はプロセスマネージャーが行う) */
export const updateEmail = (user: User, newEmail: Email): Awe<User, UserEvent> =>
  User.emit(user, { type: 'UserEmailChanged', userId: user.id, oldEmail: user.email, newEmail });

/** 退会する。退会済みなら UserAlreadyWithdrawn */
export const withdraw = (raise: Raise<UserAlreadyWithdrawn>, user: User): Awe<User, UserEvent> => {
  ensure(raise, !user.isWithdrawn, () => ({ type: 'UserAlreadyWithdrawn', userId: user.id }));
  return User.emit(user, { type: 'UserWithdrawn', userId: user.id, email: user.email });
};
