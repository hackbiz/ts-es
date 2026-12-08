// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/application/event/handler/EmailLifecycleProcessManager.kt
import {
  asCausationMetadata,
  type DomainError,
  dispatchAwe,
  type EventDispatcher,
  type EventHandler,
  type EventMetadata,
  type EventSourcedRepository,
  type Raise,
} from '@ts-es/core';
import {
  type EmailRegistration,
  releaseEmail,
  reserveEmail,
} from '../../domain/model/email-registration/email-registration.ts';
import { EmailRegistrationId } from '../../domain/model/email-registration/values.ts';
import type { SampleEvent } from '../../domain/model/sample-event.ts';
import type { Email } from '../../domain/model/user/values.ts';

/**
 * ユーザーのメールアドレスの変更と退会を受けて、メールアドレスの予約と解放を行うプロセスマネージャー
 *
 * - UserEmailChanged: 新しいアドレスを予約し(予約中なら EmailAlreadyExists で変更ごと巻き戻る)、古いアドレスを解放する
 * - UserWithdrawn: アドレスを解放する
 */
export const emailLifecycleProcessManager = (
  emailRegistrations: EventSourcedRepository<EmailRegistration, EmailRegistrationId>,
  dispatcher: EventDispatcher,
): EventHandler<SampleEvent> => {
  /** 予約中のアドレスだけを解放する(未登録・解放済みなら何もしない) */
  const release = async (raise: Raise<DomainError>, email: Email, metadata: EventMetadata) => {
    const registration = await emailRegistrations.findById(
      raise,
      EmailRegistrationId.fromEmail(email),
    );
    if (registration?.status !== 'RESERVED') return;
    await dispatchAwe(raise, dispatcher, releaseEmail(raise, registration), metadata);
  };

  return {
    canHandle: (event: SampleEvent) =>
      event.type === 'UserEmailChanged' || event.type === 'UserWithdrawn',
    handle: async (raise, envelope) => {
      const event = envelope.payload;
      const metadata = asCausationMetadata(envelope);
      switch (event.type) {
        case 'UserEmailChanged': {
          const existing = await emailRegistrations.findById(
            raise,
            EmailRegistrationId.fromEmail(event.newEmail),
          );
          const reserved = reserveEmail(raise, existing, {
            email: event.newEmail,
            userId: event.userId,
          });
          await dispatchAwe(raise, dispatcher, reserved, metadata);
          await release(raise, event.oldEmail, metadata);
          return;
        }
        case 'UserWithdrawn':
          await release(raise, event.email, metadata);
          return;
      }
    },
  };
};
