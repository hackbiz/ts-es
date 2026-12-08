// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/DockerVerification.kt
//
// compose.yaml の PostgreSQL と Kafka で、サンプルアプリの一連の流れを動かして確かめるスクリプト
//
//   docker compose up -d
//   pnpm start
//
// 接続先は環境変数 DATABASE_URL / KAFKA_BOOTSTRAP_SERVERS で変えられる
import { type DomainError, either, type Raise, type ReceivedMessage } from '@ts-es/core';
import { createKafkaEventPublisher, createKafkaEventSubscriber, KafkaConfig } from '@ts-es/kafka';
import { createPostgresDatabase } from '@ts-es/postgres';
import { Pool } from 'pg';
import { registerUserCommand, updateUserInfoCommand } from './application/command/user.ts';
import { createSampleApp } from './sample-app.ts';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/eventsourcing';
const kafkaConfig = KafkaConfig.create({
  bootstrapServers: process.env.KAFKA_BOOTSTRAP_SERVERS ?? 'localhost:29092',
});

/** 購読して最初のメッセージを返す。`timeout` ミリ秒以内に届かなければ undefined */
async function firstMessage(topic: string, timeout: number): Promise<ReceivedMessage | undefined> {
  const subscriber = createKafkaEventSubscriber(kafkaConfig);
  const timer = setTimeout(() => void subscriber.close(), timeout);
  try {
    for await (const message of subscriber.subscribe([topic], `verification-${Date.now()}`)) {
      return message;
    }
    return undefined;
  } finally {
    clearTimeout(timer);
    await subscriber.close();
  }
}

const step = (title: string) => console.log(`\n${title}`);

const pool = new Pool({ connectionString: databaseUrl });
const publisher = createKafkaEventPublisher(kafkaConfig);
try {
  step('Step 1: コンポーネントの初期化(PublishMode BOTH + Kafka への Outbox Relay)');
  const app = createSampleApp({
    database: createPostgresDatabase(pool),
    publishMode: 'BOTH',
    eventPublisher: publisher,
  });

  step('Step 2: ユーザー登録');
  const email = `docker-test-${Date.now()}@example.com`;
  const registered = await either((raise: Raise<DomainError>) =>
    app.commandBus.dispatch(raise, registerUserCommand({ email, name: 'Docker Test User' })),
  );
  if (!registered.ok) {
    console.error('ユーザー登録に失敗しました', registered.error);
    process.exitCode = 1;
  } else {
    const registration = registered.value.aggregate;
    console.log(`  UserId: ${registration.userId} / RegistrationId: ${registration.id}`);

    step('Step 3: Read Model の確認(同期処理)');
    console.log('  ', await app.queries.users.findById(registration.userId));

    step('Step 4: Outbox のエントリの確認');
    for (const entry of (await app.framework.outboxStore?.findPending(10)) ?? []) {
      console.log(`  ${entry.status} ${entry.eventType} → ${entry.topic}`);
    }

    step('Step 5: Outbox Relay の実行(→ Kafka)');
    console.log(`  配信した件数: ${await app.framework.outboxRelay?.processOnce()}`);

    step('Step 6: Kafka のメッセージの確認');
    const message = await firstMessage('events.user', 10_000);
    console.log(
      message === undefined
        ? '  メッセージが届きませんでした'
        : `  ${message.topic} key=${message.key} eventType=${message.headers.eventType}`,
    );

    step('Step 7: ユーザー情報の更新');
    const updated = await either((raise: Raise<DomainError>) =>
      app.commandBus.dispatch(
        raise,
        updateUserInfoCommand({
          userId: registration.userId,
          name: 'Updated Docker User',
          bio: 'Testing with docker compose',
        }),
      ),
    );
    console.log(
      '  ',
      updated.ok ? await app.queries.users.findById(registration.userId) : updated.error,
    );
  }
} catch (error) {
  console.error(
    'エラーが発生しました。`docker compose ps` でコンテナの状態を確認してください',
    error,
  );
  process.exitCode = 1;
} finally {
  await publisher.close();
  await pool.end();
}
