// 移植元: sample-app の KSP が生成する SampleEventSerializer
import { createEventSerializer } from '@ts-es/core';
import { diaryEvents } from '../../domain/model/diary/events.ts';
import { emailRegistrationEvents } from '../../domain/model/email-registration/events.ts';
import { friendRequestEvents } from '../../domain/model/friend-request/events.ts';
import { userEvents } from '../../domain/model/user/events.ts';

/** サンプルアプリのすべてのイベントを扱うシリアライザ */
export const sampleEventSerializer = createEventSerializer([
  ...userEvents,
  ...emailRegistrationEvents,
  ...friendRequestEvents,
  ...diaryEvents,
]);
