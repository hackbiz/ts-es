// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/core/aggregate/AggregateIdCompanionTest.kt
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CounterId } from '../../../testing/fixtures/counter.ts';
import { either } from '../../src/index.ts';

describe('generate', () => {
  it('有効なIDを生成する', () => {
    const id = CounterId.generate();

    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('連続呼出しで異なるIDを返す', () => {
    expect(CounterId.generate()).not.toBe(CounterId.generate());
  });

  it('バージョン7のUUIDを生成する', () => {
    const id = CounterId.generate();

    expect(id.charAt(14)).toBe('7');
    // RFC 9562 のバリアント(10xx)
    expect('89ab').toContain(id.charAt(19));
  });

  it('先頭48ビットに生成時刻(epoch ミリ秒)を持つ', () => {
    const before = Date.now();
    const id = CounterId.generate();
    const after = Date.now();

    const timestamp = Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);

    expect(timestamp).toBeGreaterThanOrEqual(before);
    expect(timestamp).toBeLessThanOrEqual(after);
  });
});

describe('create', () => {
  it('有効なUUID文字列からIDを作成できる', () => {
    const uuid = randomUUID();

    const result = either((raise) => CounterId.create(raise, uuid));

    expect(result).toEqual({ ok: true, value: uuid });
  });

  it('大文字のUUID文字列は小文字に正規化する', () => {
    const uuid = randomUUID();

    const result = either((raise) => CounterId.create(raise, uuid.toUpperCase()));

    expect(result).toEqual({ ok: true, value: uuid });
  });

  it('無効な文字列で InvalidAggregateIdFormat を raise する', () => {
    const result = either((raise) => CounterId.create(raise, 'not-a-uuid'));

    expect(result).toEqual({
      ok: false,
      error: {
        type: 'InvalidAggregateIdFormat',
        invalidValue: 'not-a-uuid',
        reason: 'Invalid UUID format: not-a-uuid',
      },
    });
  });
});

describe('unsafeFrom', () => {
  it('有効なUUID文字列からIDを作成できる', () => {
    const uuid = randomUUID();

    expect(CounterId.unsafeFrom(uuid)).toBe(uuid);
  });

  it('UUID として解釈できない文字列は例外を投げる(保存済みデータの破損は回復不能)', () => {
    expect(() => CounterId.unsafeFrom('not-a-uuid')).toThrow(/CounterId.*not-a-uuid/);
  });
});
