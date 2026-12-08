// 移植元(生成物の挙動):
// - framework-ksp/src/test/kotlin/com/oghrk/es/ksp/StringValueProcessorTest.kt
// - framework-ksp/src/test/kotlin/com/oghrk/es/ksp/ValueProcessorTest.kt
// - framework-ksp/src/main/kotlin/com/oghrk/es/ksp/StringValueProcessor.kt / ValueProcessor.kt
import { describe, expect, it } from 'vitest';
import { either, stringValue, value } from '../../src/index.ts';

describe('stringValue', () => {
  describe('notBlank + 長さ範囲 + trim', () => {
    const DiaryTitle = stringValue('DiaryTitle', {
      minLength: 1,
      maxLength: 10,
      notBlank: true,
      trim: true,
    });

    it('trim してから検証し、trim 後の値で生成する', () => {
      expect(either((raise) => DiaryTitle.create(raise, '  title  '))).toEqual({
        ok: true,
        value: 'title',
      });
    });

    it('空白のみの値は cannot be blank で拒否する', () => {
      expect(either((raise) => DiaryTitle.create(raise, '   '))).toEqual({
        ok: false,
        error: { type: 'InvalidDiaryTitle', reason: 'DiaryTitle cannot be blank' },
      });
    });

    it('長さが範囲外の値は between メッセージで拒否する', () => {
      expect(either((raise) => DiaryTitle.create(raise, 'x'.repeat(11)))).toEqual({
        ok: false,
        error: {
          type: 'InvalidDiaryTitle',
          reason: 'DiaryTitle must be between 1 and 10 characters',
        },
      });
    });

    it('長さは trim 後の値で判定する', () => {
      expect(either((raise) => DiaryTitle.create(raise, ` ${'x'.repeat(10)} `)).ok).toBe(true);
    });

    it('unsafeFrom は検証も trim もせずに生成する', () => {
      expect(DiaryTitle.unsafeFrom('  ')).toBe('  ');
    });
  });

  describe('pattern', () => {
    const Email = stringValue('Email', {
      pattern: '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,6}$',
    });

    it('パターンに一致する値を受け付ける', () => {
      expect(either((raise) => Email.create(raise, 'test@example.com'))).toEqual({
        ok: true,
        value: 'test@example.com',
      });
    });

    it('一致しない値は invalid format メッセージ(値を含む)で拒否する', () => {
      expect(either((raise) => Email.create(raise, 'not-an-email'))).toEqual({
        ok: false,
        error: { type: 'InvalidEmail', reason: 'Email has invalid format: not-an-email' },
      });
    });

    it('値全体が一致しなければならない(部分一致では受け付けない)', () => {
      const Code = stringValue('Code', { pattern: '[0-9]{3}' });

      expect(either((raise) => Code.create(raise, '123')).ok).toBe(true);
      expect(either((raise) => Code.create(raise, 'a123b')).ok).toBe(false);
    });
  });

  describe('maxLength + empty', () => {
    const DiaryContent = stringValue('DiaryContent', { maxLength: 5, empty: true });

    it('最大長を超える値は at most メッセージで拒否する', () => {
      expect(either((raise) => DiaryContent.create(raise, '123456'))).toEqual({
        ok: false,
        error: { type: 'InvalidDiaryContent', reason: 'DiaryContent must be at most 5 characters' },
      });
    });

    it('empty は空文字の値を返す', () => {
      expect(DiaryContent.empty()).toBe('');
    });
  });

  it('minLength のみ指定の場合は at least メッセージで拒否する', () => {
    const Tag = stringValue('Tag', { minLength: 3 });

    expect(either((raise) => Tag.create(raise, 'ab'))).toEqual({
      ok: false,
      error: { type: 'InvalidTag', reason: 'Tag must be at least 3 characters' },
    });
  });

  it('notBlank → 長さ → pattern の順に検証する', () => {
    const Code = stringValue('Code', { notBlank: true, minLength: 5, pattern: '[0-9]+' });

    expect(either((raise) => Code.create(raise, ' '))).toMatchObject({
      error: { reason: 'Code cannot be blank' },
    });
    expect(either((raise) => Code.create(raise, 'abc'))).toMatchObject({
      error: { reason: 'Code must be at least 5 characters' },
    });
    expect(either((raise) => Code.create(raise, 'abcde'))).toMatchObject({
      error: { reason: 'Code has invalid format: abcde' },
    });
  });

  describe('検証条件なし(empty のみ)', () => {
    const Bio = stringValue('Bio', { empty: true });

    it('create は raise を取らずに生成する', () => {
      expect(Bio.create('hello')).toBe('hello');
    });

    it('empty と unsafeFrom も使える', () => {
      expect(Bio.empty()).toBe('');
      expect(Bio.unsafeFrom('x')).toBe('x');
    });
  });
});

describe('value', () => {
  describe('validate あり', () => {
    const Money = value('Money', {
      validate: (amount: number) =>
        amount < 0 ? `金額は負の値にできません: ${amount}` : undefined,
    });

    it('validate が undefined を返す値で生成する', () => {
      expect(either((raise) => Money.create(raise, 100))).toEqual({ ok: true, value: 100 });
    });

    it('validate が返したメッセージを reason とするエラーを raise する', () => {
      expect(either((raise) => Money.create(raise, -1))).toEqual({
        ok: false,
        error: { type: 'InvalidMoney', reason: '金額は負の値にできません: -1' },
      });
    });

    it('unsafeFrom は検証せずに生成する', () => {
      expect(Money.unsafeFrom(-1)).toBe(-1);
    });
  });

  describe('validate なし', () => {
    const Count = value<'Count', number>('Count');

    it('create は raise を取らずに生成する', () => {
      expect(Count.create(3)).toBe(3);
      expect(Count.unsafeFrom(4)).toBe(4);
    });
  });

  it('文字列を裏付けにしても使える', () => {
    const Nickname = value('Nickname', {
      validate: (name: string) => (name.includes(' ') ? '空白を含められません' : undefined),
    });

    expect(either((raise) => Nickname.create(raise, 'a b'))).toEqual({
      ok: false,
      error: { type: 'InvalidNickname', reason: '空白を含められません' },
    });
  });
});
