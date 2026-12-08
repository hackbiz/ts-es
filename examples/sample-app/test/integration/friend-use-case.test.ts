// 移植元: sample-app/src/test/kotlin/com/oghrk/sample/integration/FriendUseCaseTest.kt
import { either } from '@ts-es/core';
import { dockerTestsEnabled } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import {
  acceptFriendRequestCommand,
  sendFriendRequestCommand,
} from '../../src/application/command/friend-request.ts';
import { dispatchOk, registerUser, useSampleApp } from '../support/sample-app.ts';

describe.runIf(await dockerTestsEnabled())('友達申請のシナリオ', () => {
  const { sampleApp } = useSampleApp();

  it('友達申請を送って承認する', async () => {
    const app = sampleApp();
    const user1Id = await registerUser(app, 'user1@example.com', 'User One');
    const user2Id = await registerUser(app, 'user2@example.com', 'User Two');

    // 友達申請を送る
    const sent = await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        sendFriendRequestCommand({ fromUserId: user1Id, toUserId: user2Id }),
      ),
    );

    // 承認待ちの申請がある
    expect(await app.queries.friends.findPendingRequestsForUser(user2Id)).toHaveLength(1);

    // 友達申請を承認する
    await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        acceptFriendRequestCommand({ requestId: sent.aggregate.id, acceptingUserId: user2Id }),
      ),
    );

    expect(await app.queries.friends.areFriends(user1Id, user2Id)).toBe(true);
    const user1Friends = await app.queries.friends.findFriendsForUser(user1Id);
    expect(user1Friends).toHaveLength(1);
    expect(user1Friends[0]).toMatchObject({ friendId: user2Id, friendName: 'User Two' });
  });

  it('自分自身には友達申請を送れない', async () => {
    const app = sampleApp();
    const userId = await registerUser(app, 'self@example.com', 'Self User');

    const result = await either((raise) =>
      app.commandBus.dispatch(
        raise,
        sendFriendRequestCommand({ fromUserId: userId, toUserId: userId }),
      ),
    );
    expect(result).toMatchObject({ ok: false, error: { type: 'CannotSendRequestToSelf' } });
  });

  it('承認待ちの申請がある相手には、どちらからも申請を送れない', async () => {
    const app = sampleApp();
    const user1Id = await registerUser(app, 'pending1@example.com', 'User One');
    const user2Id = await registerUser(app, 'pending2@example.com', 'User Two');
    await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        sendFriendRequestCommand({ fromUserId: user1Id, toUserId: user2Id }),
      ),
    );

    const result = await either((raise) =>
      app.commandBus.dispatch(
        raise,
        sendFriendRequestCommand({ fromUserId: user2Id, toUserId: user1Id }),
      ),
    );
    expect(result).toMatchObject({ ok: false, error: { type: 'PendingRequestExists' } });
  });

  it('申請の受信者以外は承認できない', async () => {
    const app = sampleApp();
    const user1Id = await registerUser(app, 'from@example.com', 'From');
    const user2Id = await registerUser(app, 'to@example.com', 'To');
    const sent = await dispatchOk((raise) =>
      app.commandBus.dispatch(
        raise,
        sendFriendRequestCommand({ fromUserId: user1Id, toUserId: user2Id }),
      ),
    );

    const result = await either((raise) =>
      app.commandBus.dispatch(
        raise,
        acceptFriendRequestCommand({ requestId: sent.aggregate.id, acceptingUserId: user1Id }),
      ),
    );
    expect(result).toMatchObject({ ok: false, error: { type: 'InvalidFriendRequestState' } });
  });
});
