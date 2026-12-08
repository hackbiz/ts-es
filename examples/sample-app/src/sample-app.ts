// 移植元:
// - sample-app/src/main/kotlin/com/oghrk/sample/DockerVerification.kt(EventSourcingFramework の配線)
// - sample-app/src/test/kotlin/com/oghrk/sample/integration/IntegrationTestFixture.kt
//
// サンプルアプリの構成要素を配線する(コンポジションルート)
import {
  type CommandBus,
  createAggregateTypeTopicResolver,
  type EventPublisher,
  type PublishMode,
} from '@ts-es/core';
import {
  createEventSourcingFramework,
  createPostgresEventStore,
  createPostgresOutboxStore,
  type EventSourcingFramework,
  type PostgresDatabase,
} from '@ts-es/postgres';
import { diaryReadModelUpdater } from './application/event-handler/diary-read-model-updater.ts';
import { emailLifecycleProcessManager } from './application/event-handler/email-lifecycle-process-manager.ts';
import { friendReadModelUpdater } from './application/event-handler/friend-read-model-updater.ts';
import { userCreationProcessManager } from './application/event-handler/user-creation-process-manager.ts';
import { userReadModelUpdater } from './application/event-handler/user-read-model-updater.ts';
import { createDiaryHandler, updateDiaryHandler } from './application/handler/diary.ts';
import {
  acceptFriendRequestHandler,
  sendFriendRequestHandler,
} from './application/handler/friend-request.ts';
import {
  registerUserHandler,
  updateUserInfoHandler,
  withdrawUserHandler,
} from './application/handler/user.ts';
import { createFriendRequestService } from './domain/service/friend-request-service.ts';
import { sampleEventSerializer } from './infrastructure/persistence/event-serializer.ts';
import {
  createRepositories,
  type Repositories,
} from './infrastructure/persistence/repositories.ts';
import {
  createDiaryQueryService,
  type DiaryQueryService,
} from './query/service/diary-query-service.ts';
import {
  createFriendQueryService,
  type FriendQueryService,
} from './query/service/friend-query-service.ts';
import {
  createUserQueryService,
  type UserQueryService,
} from './query/service/user-query-service.ts';

export type SampleAppOptions = {
  readonly database: PostgresDatabase;
  /** 既定は SYNC(Read Model の更新とプロセスマネージャーだけ)。OUTBOX / BOTH で Outbox に書く */
  readonly publishMode?: PublishMode;
  /** 設定すると Outbox Relay を配線する(`framework.start()` で起動) */
  readonly eventPublisher?: EventPublisher;
};

export type SampleApp = {
  readonly framework: EventSourcingFramework;
  readonly commandBus: CommandBus;
  readonly repositories: Repositories;
  readonly queries: {
    readonly users: UserQueryService;
    readonly friends: FriendQueryService;
    readonly diaries: DiaryQueryService;
  };
};

export function createSampleApp(options: SampleAppOptions): SampleApp {
  const { database, publishMode = 'SYNC', eventPublisher } = options;

  const eventStore = createPostgresEventStore(database, sampleEventSerializer);
  const repositories = createRepositories(eventStore, sampleEventSerializer);
  const users = createUserQueryService(database);
  const friends = createFriendQueryService(database);
  const diaries = createDiaryQueryService(database, friends);

  const framework = createEventSourcingFramework({
    database,
    eventSerializer: sampleEventSerializer,
    // プロセスマネージャーのリポジトリとフレームワークで同じイベントストアを使う
    eventStore: () => eventStore,
    outboxStore: createPostgresOutboxStore(database),
    topicResolver: createAggregateTypeTopicResolver(), // User → events.user
    publishMode,
    ...(eventPublisher !== undefined && { eventPublisher }),
    syncHandlers: [
      userReadModelUpdater(database),
      friendReadModelUpdater(database),
      diaryReadModelUpdater(database),
    ],
    processManagers: [
      (dispatcher) => userCreationProcessManager(dispatcher),
      (dispatcher) => emailLifecycleProcessManager(repositories.emailRegistrations, dispatcher),
    ],
  });

  const friendRequestService = createFriendRequestService({ users, friends });
  const commandBus = framework.commandBus((builder) =>
    builder
      .register('RegisterUser', registerUserHandler(repositories.emailRegistrations))
      .register('UpdateUserInfo', updateUserInfoHandler(repositories.users))
      .register('WithdrawUser', withdrawUserHandler(repositories.users))
      .register('SendFriendRequest', sendFriendRequestHandler(friendRequestService))
      .register('AcceptFriendRequest', acceptFriendRequestHandler(repositories.friendRequests))
      .register('CreateDiary', createDiaryHandler)
      .register('UpdateDiary', updateDiaryHandler(repositories.diaries)),
  );

  return { framework, commandBus, repositories, queries: { users, friends, diaries } };
}
