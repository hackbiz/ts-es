// 移植元: sample-app/src/test/kotlin/com/oghrk/sample/domain/model/friendrequest/FriendRequestTest.kt
import { aggregateFixture } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import type { InvalidFriendRequestState } from '../../src/domain/model/friend-request/errors.ts';
import type { FriendRequestSent } from '../../src/domain/model/friend-request/events.ts';
import {
  acceptFriendRequest,
  FriendRequest,
  rejectFriendRequest,
  sendFriendRequest,
} from '../../src/domain/model/friend-request/friend-request.ts';
import { FriendRequestId } from '../../src/domain/model/friend-request/values.ts';
import { UserId } from '../../src/domain/model/user/values.ts';

describe('FriendRequest', () => {
  const { given, givenNothing } = aggregateFixture(FriendRequest.reconstitute);

  const requestId = FriendRequestId.generate();
  const fromUserId = UserId.generate();
  const toUserId = UserId.generate();
  const sent: FriendRequestSent = { type: 'FriendRequestSent', requestId, fromUserId, toUserId };

  describe('sendFriendRequest', () => {
    it('FriendRequestSent を発行して承認待ちの友達申請を作る', () => {
      givenNothing()
        .whenCreate(() => sendFriendRequest(requestId, fromUserId, toUserId))
        .thenEvents(({ single }) => {
          single('FriendRequestSent', (event) => {
            expect(event.requestId).toBe(requestId);
            expect(event.fromUserId).toBe(fromUserId);
            expect(event.toUserId).toBe(toUserId);
          });
        })
        .thenState((request) => {
          expect(request.id).toBe(requestId);
          expect(request.fromUserId).toBe(fromUserId);
          expect(request.toUserId).toBe(toUserId);
          expect(request.status).toBe('PENDING');
          expect(request.version).toBe(1);
        });
    });
  });

  describe('acceptFriendRequest', () => {
    it('承認待ちの申請を承認して FriendRequestAccepted を発行する', () => {
      given(sent)
        .whenCommand((raise, request) => acceptFriendRequest(raise, request))
        .thenEvents(({ single }) => {
          single('FriendRequestAccepted', (event) => {
            expect(event.requestId).toBe(requestId);
            expect(event.fromUserId).toBe(fromUserId);
            expect(event.toUserId).toBe(toUserId);
          });
        })
        .thenState((request) => {
          expect(request.status).toBe('ACCEPTED');
          expect(request.version).toBe(2);
        });
    });

    it('承認済みの申請は承認できない', () => {
      given(sent, { type: 'FriendRequestAccepted', requestId, fromUserId, toUserId })
        .whenCommand((raise, request) => acceptFriendRequest(raise, request))
        .thenError<InvalidFriendRequestState>('InvalidFriendRequestState');
    });
  });

  describe('rejectFriendRequest', () => {
    it('承認待ちの申請を拒否して FriendRequestRejected を発行する', () => {
      given(sent)
        .whenCommand((raise, request) => rejectFriendRequest(raise, request))
        .thenEvents(({ single }) => {
          single('FriendRequestRejected', (event) => {
            expect(event.requestId).toBe(requestId);
            expect(event.fromUserId).toBe(fromUserId);
            expect(event.toUserId).toBe(toUserId);
          });
        })
        .thenState((request) => {
          expect(request.status).toBe('REJECTED');
          expect(request.version).toBe(2);
        });
    });

    it('拒否済みの申請は拒否できない', () => {
      given(sent, { type: 'FriendRequestRejected', requestId, fromUserId, toUserId })
        .whenCommand((raise, request) => rejectFriendRequest(raise, request))
        .thenError<InvalidFriendRequestState>('InvalidFriendRequestState');
    });
  });

  describe('reconstitute', () => {
    it('イベント列から友達申請を復元する', () => {
      given(sent, { type: 'FriendRequestAccepted', requestId, fromUserId, toUserId })
        .whenCommand((raise, request) => acceptFriendRequest(raise, request))
        .thenError<InvalidFriendRequestState>('InvalidFriendRequestState');
    });
  });
});
