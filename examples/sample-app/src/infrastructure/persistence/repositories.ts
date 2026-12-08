// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/infrastructure/persistence/Exposed*Repository.kt
// (移植元のリポジトリインターフェースは domain にあるが、規約に合わせてインフラストラクチャ側に置く)
import {
  createEventSourcedRepository,
  createTimeTravelRepository,
  type EventSerializer,
  type EventSourcedRepository,
  type EventStore,
  type EventStoreError,
  type Raise,
  type TimeTravelRepository,
} from '@ts-es/core';
import { Diary } from '../../domain/model/diary/diary.ts';
import type { DiaryId } from '../../domain/model/diary/values.ts';
import { EmailRegistration } from '../../domain/model/email-registration/email-registration.ts';
import { EmailRegistrationId } from '../../domain/model/email-registration/values.ts';
import { FriendRequest } from '../../domain/model/friend-request/friend-request.ts';
import type { FriendRequestId } from '../../domain/model/friend-request/values.ts';
import { User } from '../../domain/model/user/user.ts';
import type { Email, UserId } from '../../domain/model/user/values.ts';

export type UserRepository = EventSourcedRepository<User, UserId> &
  TimeTravelRepository<User, UserId>;

export type EmailRegistrationRepository = EventSourcedRepository<
  EmailRegistration,
  EmailRegistrationId
> & {
  /** メールアドレスの予約を取得する(ID はメールアドレスから導出する) */
  findByEmail(raise: Raise<EventStoreError>, email: Email): Promise<EmailRegistration | undefined>;
};

export type Repositories = {
  readonly users: UserRepository;
  readonly emailRegistrations: EmailRegistrationRepository;
  readonly friendRequests: EventSourcedRepository<FriendRequest, FriendRequestId>;
  readonly diaries: EventSourcedRepository<Diary, DiaryId>;
};

export function createRepositories(
  eventStore: EventStore,
  serializer: EventSerializer,
): Repositories {
  const emailRegistrations = createEventSourcedRepository({
    eventStore,
    serializer,
    aggregate: EmailRegistration,
  });
  return {
    users: createTimeTravelRepository({ eventStore, serializer, aggregate: User }),
    emailRegistrations: {
      ...emailRegistrations,
      findByEmail: (raise, email) =>
        emailRegistrations.findById(raise, EmailRegistrationId.fromEmail(email)),
    },
    friendRequests: createEventSourcedRepository({
      eventStore,
      serializer,
      aggregate: FriendRequest,
    }),
    diaries: createEventSourcedRepository({ eventStore, serializer, aggregate: Diary }),
  };
}
