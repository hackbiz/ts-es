// 移植元: sample-app/src/main/kotlin/com/oghrk/sample/domain/model/emailregistration/{EmailRegistrationId,EmailRegistrationStatus}.kt
import { createHash } from 'node:crypto';
import { type AggregateId, defineAggregateId } from '@ts-es/core';
import { z } from 'zod';
import type { Email } from '../user/values.ts';

const emailRegistrationId = defineAggregateId('EmailRegistrationId');

export const EmailRegistrationId = {
  ...emailRegistrationId,
  /**
   * メールアドレスから決定的に ID を導出する
   *
   * 同じアドレスは常に同じ集約になり、イベントストアの楽観ロックでアドレスの一意性を保証できる。
   * 移植元の `UUID.nameUUIDFromBytes`(MD5 による UUIDv3)と同じ値になる。
   */
  fromEmail: (email: Email): EmailRegistrationId => {
    const bytes = createHash('md5').update(email, 'utf8').digest();
    bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x30, 6); // バージョン 3
    bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8); // バリアント(IETF)
    const hex = bytes.toString('hex');
    return emailRegistrationId.unsafeFrom(
      [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join(
        '-',
      ),
    );
  },
};
export type EmailRegistrationId = AggregateId<'EmailRegistrationId'>;

export type EmailRegistrationStatus = 'RESERVED' | 'RELEASED';

export const emailRegistrationIdSchema = z.string().transform(EmailRegistrationId.unsafeFrom);
