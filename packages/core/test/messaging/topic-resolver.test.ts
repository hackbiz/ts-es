// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/messaging/TopicResolver.kt
// (移植元に専用テストはない。3 種のリゾルバの振る舞いを検証する)
import { describe, expect, it } from 'vitest';
import {
  createAggregateTypeTopicResolver,
  createEventTypeTopicResolver,
  createSingleTopicResolver,
  type DomainEvent,
  eventEnvelope,
} from '../../src/index.ts';

const aggregateId = '0190a8b4-4c3e-7a10-8e4b-0123456789ab';

const envelopeOf = (type: string, aggregateType = 'UserProfile') =>
  eventEnvelope<DomainEvent>({ payload: { type }, aggregateId, aggregateType });

describe('createAggregateTypeTopicResolver', () => {
  it('集約タイプを小文字にしてプレフィックスを付ける(既定は events)', () => {
    expect(createAggregateTypeTopicResolver().resolve(envelopeOf('UserRegistered'))).toBe(
      'events.userprofile',
    );
    expect(
      createAggregateTypeTopicResolver({ prefix: 'app' }).resolve(envelopeOf('UserRegistered')),
    ).toBe('app.userprofile');
  });

  it('小文字の集約タイプに対する上書きがあればそのトピックを使う', () => {
    const resolver = createAggregateTypeTopicResolver({
      topicOverrides: { userprofile: 'profiles' },
    });

    expect(resolver.resolve(envelopeOf('UserRegistered'))).toBe('profiles');
    expect(resolver.resolve(envelopeOf('DiaryCreated', 'Diary'))).toBe('events.diary');
  });
});

describe('createEventTypeTopicResolver', () => {
  it('キャメルケースのイベントタイプをケバブケースにしてプレフィックスを付ける', () => {
    expect(createEventTypeTopicResolver().resolve(envelopeOf('UserRegistered'))).toBe(
      'events.user-registered',
    );
    expect(
      createEventTypeTopicResolver({ prefix: 'app' }).resolve(envelopeOf('user.registered')),
    ).toBe('app.user.registered');
  });
});

describe('createSingleTopicResolver', () => {
  it('すべてのイベントを同じトピックに解決する(既定は domain-events)', () => {
    expect(createSingleTopicResolver().resolve(envelopeOf('UserRegistered'))).toBe('domain-events');
    expect(createSingleTopicResolver('all').resolve(envelopeOf('DiaryCreated', 'Diary'))).toBe(
      'all',
    );
  });
});

describe('resolvePartitionKey', () => {
  it('どのリゾルバも集約IDをパーティションキーにする', () => {
    for (const resolver of [
      createAggregateTypeTopicResolver(),
      createEventTypeTopicResolver(),
      createSingleTopicResolver(),
    ]) {
      expect(resolver.resolvePartitionKey(envelopeOf('UserRegistered'))).toBe(aggregateId);
    }
  });
});
