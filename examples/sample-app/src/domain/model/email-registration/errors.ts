// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/emailregistration/EmailRegistrationError.kt
import type { Email } from '../user/values.ts';

export type EmailAlreadyExists = { readonly type: 'EmailAlreadyExists'; readonly email: Email };
export type EmailNotReserved = { readonly type: 'EmailNotReserved'; readonly email: Email };

export type EmailRegistrationError = EmailAlreadyExists | EmailNotReserved;
