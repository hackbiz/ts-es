import { describe, expectTypeOf, it } from 'vitest';
import {
  either,
  type InvalidValue,
  type Raise,
  type Result,
  stringValue,
  type ValidationError,
  type Value,
  value,
} from '../../src/index.ts';

const DiaryTitle = stringValue('DiaryTitle', { minLength: 1, maxLength: 100 });
type DiaryTitle = Value<'DiaryTitle', string>;

const Bio = stringValue('Bio', { empty: true });
type Bio = Value<'Bio', string>;

const Money = value('Money', {
  validate: (amount: number) => (amount < 0 ? 'negative' : undefined),
});
type Money = Value<'Money', number>;

describe('stringValue', () => {
  it('名前ごとに区別されるブランド付きの文字列を返す', () => {
    expectTypeOf(DiaryTitle.unsafeFrom('x')).toEqualTypeOf<DiaryTitle>();
    expectTypeOf<DiaryTitle>().toExtend<string>();
    expectTypeOf<Bio>().not.toExtend<DiaryTitle>();
    expectTypeOf<string>().not.toExtend<DiaryTitle>();
  });

  it('検証条件があれば create は Invalid<名前> を raise する', () => {
    const result = either((raise: Raise<InvalidValue<'DiaryTitle'>>) =>
      DiaryTitle.create(raise, 'x'),
    );
    expectTypeOf(result).toEqualTypeOf<Result<InvalidValue<'DiaryTitle'>, DiaryTitle>>();
    expectTypeOf<InvalidValue<'DiaryTitle'>>().toEqualTypeOf<{
      readonly type: 'InvalidDiaryTitle';
      readonly reason: string;
    }>();
    expectTypeOf<InvalidValue<'DiaryTitle'>>().toExtend<ValidationError>();
  });

  it('検証条件がなければ create は raise を取らない', () => {
    expectTypeOf(Bio.create('x')).toEqualTypeOf<Bio>();
    // @ts-expect-error 検証条件がある場合は raise が必要
    DiaryTitle.create('x');
  });

  it('empty は empty: true を指定した場合だけ使える', () => {
    expectTypeOf(Bio.empty()).toEqualTypeOf<Bio>();
    // @ts-expect-error empty: true を指定していない
    DiaryTitle.empty();
  });
});

describe('value', () => {
  it('validate の引数型を裏付け型とする', () => {
    expectTypeOf(Money.unsafeFrom(1)).toEqualTypeOf<Money>();
    expectTypeOf<Money>().toExtend<number>();
    // @ts-expect-error 裏付け型と異なる
    Money.unsafeFrom('1');
  });

  it('validate があれば create は Invalid<名前> を raise する', () => {
    const result = either((raise: Raise<InvalidValue<'Money'>>) => Money.create(raise, 1));
    expectTypeOf(result).toEqualTypeOf<Result<InvalidValue<'Money'>, Money>>();
  });

  it('validate がなければ create は raise を取らない', () => {
    const Count = value<'Count', number>('Count');
    expectTypeOf(Count.create(1)).toEqualTypeOf<Value<'Count', number>>();
  });
});
