// 移植元: sample-app/src/test/kotlin/com/oghrk/sample/integration/UserUseCaseTest.kt
import { either } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  registerUserCommand,
  updateUserInfoCommand,
  withdrawUserCommand,
} from '../../src/application/command/user.ts';
import { Email } from '../../src/domain/model/user/values.ts';
import { dispatchOk, registerUser, useSampleApp } from '../support/sample-app.ts';

describe.runIf(await dockerTestsEnabled())('ユーザーの登録と更新のシナリオ', () => {
  const { sampleApp } = useSampleApp();

  it('ユーザーを登録して情報を更新する', async () => {
    const app = sampleApp({ publishMode: 'BOTH' });

    const userId = await registerUser(app, 'test@example.com', 'Test User');

    // Read Model を確認する
    const readModel = await app.queries.users.findById(userId);
    expect(readModel).toMatchObject({ email: 'test@example.com', name: 'Test User' });

    // ユーザー情報を更新する
    const updated = await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        updateUserInfoCommand({ userId, name: 'Updated Name', bio: 'Hello World' }),
      ),
    );
    expect(updated.aggregate.name).toBe('Updated Name');
    expect(updated.aggregate.bio).toBe('Hello World');

    // 更新後の Read Model を確認する
    expect(await app.queries.users.findById(userId)).toMatchObject({
      name: 'Updated Name',
      bio: 'Hello World',
    });
  });

  it('ユーザーが退会する', async () => {
    const app = sampleApp();

    const userId = await registerUser(app, 'withdraw@example.com', 'Withdrawing User');

    const withdrawn = await dispatchOk((raise) =>
      app.commandBus.dispatch(raise, withdrawUserCommand({ userId })),
    );
    expect(withdrawn.aggregate.isWithdrawn).toBe(true);

    expect(await app.queries.users.findById(userId)).toMatchObject({ isWithdrawn: true });
  });

  it('登録済みのメールアドレスでは登録できない', async () => {
    const app = sampleApp();

    await registerUser(app, 'dup@example.com', 'First User');

    const second = await either((raise) =>
      app.commandBus.dispatch(
        raise,
        registerUserCommand({ email: 'dup@example.com', name: 'Second User' }),
      ),
    );
    expect(second).toMatchObject({ ok: false, error: { type: 'EmailAlreadyExists' } });
  });

  it('退会後は同じメールアドレスで登録し直せる', async () => {
    const app = sampleApp();

    const firstUserId = await registerUser(app, 'reuse@example.com', 'First User');
    await dispatchOk((raise) =>
      app.commandBus.dispatch(raise, withdrawUserCommand({ userId: firstUserId })),
    );

    // メールアドレスが解放されている
    const released = await either((raise) =>
      app.repositories.emailRegistrations.findByEmail(raise, Email.unsafeFrom('reuse@example.com')),
    );
    expect(released).toMatchObject({ ok: true, value: { status: 'RELEASED' } });

    // 同じメールアドレスで登録し直す
    const secondUserId = await registerUser(app, 'reuse@example.com', 'Second User');
    expect(secondUserId).not.toBe(firstUserId);

    expect(await app.queries.users.findById(secondUserId)).toMatchObject({
      name: 'Second User',
      email: 'reuse@example.com',
    });
  });

  it('メールアドレスの変更で新しいアドレスを予約し、古いアドレスを解放する', async () => {
    const app = sampleApp();

    const userId = await registerUser(app, 'old@example.com', 'Test User');

    await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        updateUserInfoCommand({ userId, name: 'Test User', bio: '', email: 'new@example.com' }),
      ),
    );

    const findByEmail = (email: string) =>
      either((raise) =>
        app.repositories.emailRegistrations.findByEmail(raise, Email.unsafeFrom(email)),
      );
    // 新しいアドレスは予約済み
    expect(await findByEmail('new@example.com')).toMatchObject({
      ok: true,
      value: { status: 'RESERVED', userId },
    });
    // 古いアドレスは解放済み
    expect(await findByEmail('old@example.com')).toMatchObject({
      ok: true,
      value: { status: 'RELEASED' },
    });
    // Read Model のメールアドレスも変わる
    expect(await app.queries.users.findById(userId)).toMatchObject({ email: 'new@example.com' });
  });
});
