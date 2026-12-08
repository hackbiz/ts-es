// 移植元: sample-app/src/test/kotlin/com/oghrk/sample/domain/model/user/UserTest.kt
import { either } from '@ts-es/core';
import { aggregateFixture } from '@ts-es/testing';
import { describe, expect, it } from 'vitest';
import type { UserAlreadyWithdrawn } from '../../src/domain/model/user/errors.ts';
import type { UserRegistered } from '../../src/domain/model/user/events.ts';
import { User, updateEmail, updateInfo, withdraw } from '../../src/domain/model/user/user.ts';
import { Bio, Email, UserId, UserName } from '../../src/domain/model/user/values.ts';

describe('User', () => {
  const { given } = aggregateFixture(User.reconstitute);

  const userId = UserId.generate();
  const email = Email.unsafeFrom('test@example.com');
  const name = UserName.unsafeFrom('Test User');
  const registered: UserRegistered = { type: 'user.registered', userId, email, name };

  describe('UserRegistered からの生成', () => {
    it('UserRegistered イベントからユーザーを生成する', () => {
      given(registered)
        .whenCommand((_raise, user) => updateInfo(user, name, Bio.empty()))
        .thenState((user) => {
          expect(user.id).toBe(userId);
          expect(user.email).toBe(email);
          expect(user.name).toBe(name);
          expect(user.bio).toBe(Bio.empty());
          expect(user.isWithdrawn).toBe(false);
        });
    });
  });

  describe('updateInfo', () => {
    it('ユーザー情報を更新して UserInfoUpdated を発行する', () => {
      const newName = UserName.unsafeFrom('Updated Name');
      const newBio = Bio.create('My bio');

      given(registered)
        .whenCommand((_raise, user) => updateInfo(user, newName, newBio))
        .thenEvents(({ single }) => {
          single('UserInfoUpdated', (event) => {
            expect(event.name).toBe(newName);
            expect(event.bio).toBe(newBio);
          });
        })
        .thenState((user) => {
          expect(user.name).toBe(newName);
          expect(user.bio).toBe(newBio);
          expect(user.version).toBe(2);
        });
    });
  });

  describe('updateEmail', () => {
    it('メールアドレスを変更して UserEmailChanged を発行する', () => {
      const newEmail = Email.unsafeFrom('newemail@example.com');

      given(registered)
        .whenCommand((_raise, user) => updateEmail(user, newEmail))
        .thenEvents(({ single }) => {
          single('UserEmailChanged', (event) => {
            expect(event.oldEmail).toBe(email);
            expect(event.newEmail).toBe(newEmail);
          });
        })
        .thenState((user) => {
          expect(user.email).toBe(newEmail);
          expect(user.version).toBe(2);
        });
    });
  });

  describe('withdraw', () => {
    it('退会して UserWithdrawn を発行する', () => {
      given(registered)
        .whenCommand((raise, user) => withdraw(raise, user))
        .thenEvents(({ single }) => {
          single('UserWithdrawn', (event) => expect(event.userId).toBe(userId));
        })
        .thenState((user) => {
          expect(user.isWithdrawn).toBe(true);
          expect(user.version).toBe(2);
        });
    });

    it('退会済みのユーザーは退会できない', () => {
      given(registered, { type: 'UserWithdrawn', userId, email })
        .whenCommand((raise, user) => withdraw(raise, user))
        .thenError<UserAlreadyWithdrawn>('UserAlreadyWithdrawn', (error) =>
          expect(error.userId).toBe(userId),
        );
    });
  });

  describe('reconstitute', () => {
    it('イベント列からユーザーを復元する', () => {
      const newName = UserName.unsafeFrom('Updated Name');
      const newBio = Bio.create('My bio');

      given(registered, { type: 'UserInfoUpdated', userId, name: newName, bio: newBio })
        .whenCommand((_raise, user) => updateInfo(user, newName, newBio))
        .thenState((user) => {
          expect(user.name).toBe(newName);
          expect(user.bio).toBe(newBio);
          expect(user.version).toBe(3);
        });
    });

    it('メールアドレスの変更と退会を含むイベント列から復元する', () => {
      const newEmail = Email.unsafeFrom('new@example.com');

      given(
        registered,
        { type: 'UserEmailChanged', userId, oldEmail: email, newEmail },
        { type: 'UserWithdrawn', userId, email },
      )
        .whenCommand((raise, user) => withdraw(raise, user))
        .thenError<UserAlreadyWithdrawn>('UserAlreadyWithdrawn');
    });
  });
});

describe('ユーザーの値オブジェクト', () => {
  describe('Email.create', () => {
    it('正しいメールアドレスを作成できる', () => {
      expect(either((raise) => Email.create(raise, 'test@example.com')).ok).toBe(true);
    });

    it('不正なメールアドレスを拒否する', () => {
      expect(either((raise) => Email.create(raise, 'invalid-email'))).toMatchObject({
        ok: false,
        error: { type: 'InvalidEmail' },
      });
    });

    it('空のメールアドレスを拒否する', () => {
      expect(either((raise) => Email.create(raise, '')).ok).toBe(false);
    });
  });

  describe('UserName.create', () => {
    it('正しいユーザー名を作成できる', () => {
      expect(either((raise) => UserName.create(raise, 'Valid Name')).ok).toBe(true);
    });

    it('空のユーザー名を拒否する', () => {
      expect(either((raise) => UserName.create(raise, '')).ok).toBe(false);
    });

    it('長すぎるユーザー名を拒否する', () => {
      expect(either((raise) => UserName.create(raise, 'a'.repeat(51))).ok).toBe(false);
    });
  });
});
