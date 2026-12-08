// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/application/command/user/*.kt
import { type Awe, type Command, createCommand } from '@ts-es/core';
import type { EmailRegistration } from '../../domain/model/email-registration/email-registration.ts';
import type { EmailRegistrationEvent } from '../../domain/model/email-registration/events.ts';
import type { UserEvent } from '../../domain/model/user/events.ts';
import type { User } from '../../domain/model/user/user.ts';

/** ユーザー登録。メールアドレスを予約し、予約を受けたプロセスマネージャーがユーザーを作る */
export type RegisterUserCommand = Command<
  'RegisterUser',
  Awe<EmailRegistration, EmailRegistrationEvent>
> & {
  readonly email: string;
  readonly name: string;
};

/** ユーザー情報の更新。`email` を渡すとメールアドレスも変更する */
export type UpdateUserInfoCommand = Command<'UpdateUserInfo', Awe<User, UserEvent>> & {
  readonly userId: string;
  readonly name: string;
  readonly bio: string;
  readonly email?: string;
};

export type WithdrawUserCommand = Command<'WithdrawUser', Awe<User, UserEvent>> & {
  readonly userId: string;
};

export const registerUserCommand = (init: { readonly email: string; readonly name: string }) =>
  createCommand<RegisterUserCommand>({ type: 'RegisterUser', ...init });

export const updateUserInfoCommand = (init: {
  readonly userId: string;
  readonly name: string;
  readonly bio: string;
  readonly email?: string;
}) => createCommand<UpdateUserInfoCommand>({ type: 'UpdateUserInfo', ...init });

export const withdrawUserCommand = (init: { readonly userId: string }) =>
  createCommand<WithdrawUserCommand>({ type: 'WithdrawUser', ...init });
