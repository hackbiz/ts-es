// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/emailregistration/EmailRegistration.kt
//
// メールアドレスを集約 ID にした専用の集約で、集約をまたぐメールアドレスの一意性を保証する
// (詳しくは examples/sample-app/README.md の「メールアドレスの一意性」を参照)
import { type Aggregate, type Awe, defineAggregate, ensure, type Raise } from '@ts-es/core';
import type { Email, UserId, UserName } from '../user/values.ts';
import type { EmailAlreadyExists, EmailNotReserved } from './errors.ts';
import type { EmailRegistrationEvent, EmailReleased, EmailReserved } from './events.ts';
import { EmailRegistrationId, type EmailRegistrationStatus } from './values.ts';

type EmailRegistrationState = {
  readonly id: EmailRegistrationId;
  readonly email: Email;
  readonly userId: UserId;
  readonly userName?: UserName;
  readonly status: EmailRegistrationStatus;
};

const fromReserved = ({
  registrationId,
  email,
  userId,
  userName,
}: EmailReserved): EmailRegistrationState => ({
  id: registrationId,
  email,
  userId,
  ...(userName !== undefined && { userName }),
  status: 'RESERVED',
});

export const EmailRegistration = defineAggregate({
  type: 'EmailRegistration',
  initial: {
    event: 'EmailReserved',
    create: fromReserved,
  },
  evolve: (
    state: EmailRegistrationState,
    event: EmailReserved | EmailReleased,
  ): EmailRegistrationState => {
    switch (event.type) {
      case 'EmailReserved':
        return fromReserved(event);
      case 'EmailReleased':
        return { ...state, status: 'RELEASED' };
    }
  },
});
export type EmailRegistration = Aggregate<EmailRegistrationState>;

/**
 * メールアドレスを予約する
 *
 * 未登録(`existing` が undefined)なら新しい集約を作り、解放済みなら同じ集約で予約し直す。
 * 予約中なら EmailAlreadyExists。ユーザー登録のときは `userName` を渡す(UserCreationProcessManager が
 * EmailReserved を受けてユーザーを作る)。
 */
export const reserveEmail = (
  raise: Raise<EmailAlreadyExists>,
  existing: EmailRegistration | undefined,
  reservation: { readonly email: Email; readonly userId: UserId; readonly userName?: UserName },
): Awe<EmailRegistration, EmailRegistrationEvent> => {
  const event: EmailReserved = {
    type: 'EmailReserved',
    registrationId: EmailRegistrationId.fromEmail(reservation.email),
    ...reservation,
  };
  if (existing === undefined) return EmailRegistration.create(event);
  ensure(raise, existing.status === 'RELEASED', () => ({
    type: 'EmailAlreadyExists',
    email: reservation.email,
  }));
  return EmailRegistration.emit(existing, event);
};

/** 予約中のメールアドレスを解放する。予約中でなければ EmailNotReserved */
export const releaseEmail = (
  raise: Raise<EmailNotReserved>,
  registration: EmailRegistration,
): Awe<EmailRegistration, EmailRegistrationEvent> => {
  ensure(raise, registration.status === 'RESERVED', () => ({
    type: 'EmailNotReserved',
    email: registration.email,
  }));
  return EmailRegistration.emit(registration, {
    type: 'EmailReleased',
    registrationId: registration.id,
    email: registration.email,
    previousUserId: registration.userId,
  });
};
