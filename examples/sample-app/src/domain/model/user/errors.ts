// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/user/UserError.kt
import type { UserId } from './values.ts';

export type UserNotFound = { readonly type: 'UserNotFound'; readonly userId: UserId };
export type UserAlreadyWithdrawn = {
  readonly type: 'UserAlreadyWithdrawn';
  readonly userId: UserId;
};

export type UserError = UserNotFound | UserAlreadyWithdrawn;
