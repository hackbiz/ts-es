// 移植元:
// - sample-app/src/main/kotlin/com/oghrk/sample/application/handler/RegisterUserCommandHandler.kt
// - sample-app/src/main/kotlin/com/oghrk/sample/application/handler/UpdateUserInfoCommandHandler.kt
// - sample-app/src/main/kotlin/com/oghrk/sample/application/handler/WithdrawUserCommandHandler.kt
import {
  andThen,
  type CommandHandler,
  type DomainError,
  type EventSourcedRepository,
  ensureNotNull,
  type Raise,
} from '@ts-es/core';
import {
  type EmailRegistration,
  reserveEmail,
} from '../../domain/model/email-registration/email-registration.ts';
import { EmailRegistrationId } from '../../domain/model/email-registration/values.ts';
import type { UserNotFound } from '../../domain/model/user/errors.ts';
import { type User, updateEmail, updateInfo, withdraw } from '../../domain/model/user/user.ts';
import { Bio, Email, UserId, UserName } from '../../domain/model/user/values.ts';
import type {
  RegisterUserCommand,
  UpdateUserInfoCommand,
  WithdrawUserCommand,
} from '../command/user.ts';

export const registerUserHandler =
  (
    emailRegistrations: EventSourcedRepository<EmailRegistration, EmailRegistrationId>,
  ): CommandHandler<RegisterUserCommand> =>
  async (raise, command) => {
    const email = Email.create(raise, command.email);
    const userName = UserName.create(raise, command.name);
    const existing = await emailRegistrations.findById(raise, EmailRegistrationId.fromEmail(email));
    return reserveEmail(raise, existing, { email, userId: UserId.generate(), userName });
  };

/** ユーザーを読み込む。無ければ UserNotFound */
const loadUser = async (
  raise: Raise<DomainError>,
  users: EventSourcedRepository<User, UserId>,
  rawUserId: string,
) => {
  const userId = UserId.create(raise, rawUserId);
  return ensureNotNull(
    raise,
    await users.findById(raise, userId),
    (): UserNotFound => ({ type: 'UserNotFound', userId }),
  );
};

export const updateUserInfoHandler =
  (users: EventSourcedRepository<User, UserId>): CommandHandler<UpdateUserInfoCommand> =>
  async (raise, command) => {
    const user = await loadUser(raise, users, command.userId);
    const name = UserName.create(raise, command.name);
    const bio = Bio.create(command.bio);
    if (command.email === undefined) return updateInfo(user, name, bio);
    return andThen(updateEmail(user, Email.create(raise, command.email)), (changed) =>
      updateInfo(changed, name, bio),
    );
  };

export const withdrawUserHandler =
  (users: EventSourcedRepository<User, UserId>): CommandHandler<WithdrawUserCommand> =>
  async (raise, command) =>
    withdraw(raise, await loadUser(raise, users, command.userId));
