import type { DiaryEvent } from './diary/events.ts';
import type { EmailRegistrationEvent } from './email-registration/events.ts';
import type { FriendRequestEvent } from './friend-request/events.ts';
import type { UserEvent } from './user/events.ts';

/** サンプルアプリのすべてのイベント(プロセスマネージャーが受け取るイベント) */
export type SampleEvent = UserEvent | EmailRegistrationEvent | FriendRequestEvent | DiaryEvent;
