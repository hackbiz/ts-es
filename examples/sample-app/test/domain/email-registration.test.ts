// 移植元に集約単体のテストは無い(sample-app の UserUseCaseTest で間接的に検証している)。
// ドメインのメソッドごとの振る舞いと、ID の導出が Kotlin 版と一致することをここで確かめる
import { aggregateFixture } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  EmailRegistration,
  releaseEmail,
  reserveEmail,
} from '../../src/domain/model/email-registration/email-registration.ts';
import type {
  EmailAlreadyExists,
  EmailNotReserved,
} from '../../src/domain/model/email-registration/errors.ts';
import type { EmailReserved } from '../../src/domain/model/email-registration/events.ts';
import { EmailRegistrationId } from '../../src/domain/model/email-registration/values.ts';
import { Email, UserId, UserName } from '../../src/domain/model/user/values.ts';

describe('EmailRegistrationId.fromEmail', () => {
  it('Kotlin 版(UUID.nameUUIDFromBytes)と同じ UUIDv3 をメールアドレスから導出する', () => {
    expect(EmailRegistrationId.fromEmail(Email.unsafeFrom('test@example.com'))).toBe(
      '55502f40-dc8b-3c76-9880-b10874abc9d0',
    );
  });
});

describe('EmailRegistration', () => {
  const { given, givenNothing } = aggregateFixture(EmailRegistration.reconstitute);

  const email = Email.unsafeFrom('test@example.com');
  const registrationId = EmailRegistrationId.fromEmail(email);
  const userId = UserId.generate();
  const userName = UserName.unsafeFrom('Test User');
  const reserved: EmailReserved = { type: 'EmailReserved', registrationId, email, userId };

  describe('reserveEmail', () => {
    it('未登録のメールアドレスなら EmailReserved を発行して予約する', () => {
      givenNothing()
        .whenCreate((raise) => reserveEmail(raise, undefined, { email, userId, userName }))
        .thenEvents(({ single }) => {
          single('EmailReserved', (event) => {
            expect(event.registrationId).toBe(registrationId);
            expect(event.userId).toBe(userId);
            expect(event.userName).toBe(userName);
          });
        })
        .thenState((registration) => {
          expect(registration.id).toBe(registrationId);
          expect(registration.status).toBe('RESERVED');
          expect(registration.version).toBe(1);
        });
    });

    it('解放済みのメールアドレスなら別のユーザーで予約し直す', () => {
      const nextUserId = UserId.generate();

      given(reserved, { type: 'EmailReleased', registrationId, email, previousUserId: userId })
        .whenCommand((raise, registration) =>
          reserveEmail(raise, registration, { email, userId: nextUserId }),
        )
        .thenEvents(({ single }) => {
          single('EmailReserved', (event) => expect(event.userId).toBe(nextUserId));
        })
        .thenState((registration) => {
          expect(registration.status).toBe('RESERVED');
          expect(registration.userId).toBe(nextUserId);
          expect(registration.version).toBe(3);
        });
    });

    it('予約中のメールアドレスは予約できない', () => {
      given(reserved)
        .whenCommand((raise, registration) =>
          reserveEmail(raise, registration, { email, userId: UserId.generate() }),
        )
        .thenError<EmailAlreadyExists>('EmailAlreadyExists', (error) =>
          expect(error.email).toBe(email),
        );
    });
  });

  describe('releaseEmail', () => {
    it('予約中のメールアドレスを解放して EmailReleased を発行する', () => {
      given(reserved)
        .whenCommand((raise, registration) => releaseEmail(raise, registration))
        .thenEvents(({ single }) => {
          single('EmailReleased', (event) => expect(event.previousUserId).toBe(userId));
        })
        .thenState((registration) => expect(registration.status).toBe('RELEASED'));
    });

    it('解放済みのメールアドレスは解放できない', () => {
      given(reserved, { type: 'EmailReleased', registrationId, email, previousUserId: userId })
        .whenCommand((raise, registration) => releaseEmail(raise, registration))
        .thenError<EmailNotReserved>('EmailNotReserved');
    });
  });
});
