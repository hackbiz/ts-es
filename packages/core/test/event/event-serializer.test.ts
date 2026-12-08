// 移植元(生成物の挙動):
// - framework-ksp/src/test/kotlin/com/oghrk/es/ksp/EventSerializerProcessorTest.kt
//   (@EventGroup のシリアライズ、@SourcedEvent の type / aliases、@FieldDefault)
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/EventMetadataJsonSerializerTest.kt
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/EsInstantSerializerTest.kt
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CounterCreated,
  type CounterEvent,
  CounterId,
  CounterIncremented,
  counterEventSerializer,
} from '../../../testing/fixtures/counter.ts';
import {
  createEventSerializer,
  defineEvent,
  type EventMetadata,
  type EventOf,
  jsonPayloadCodec,
} from '../../src/index.ts';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (json: string) => new TextEncoder().encode(json);

describe('serialize / deserialize', () => {
  const id = CounterId.generate();
  const event: CounterEvent = { type: 'CounterCreated', counterId: id, initialValue: 10 };

  it('type を除いたフィールドを JSON ペイロードにする', () => {
    expect(JSON.parse(text(counterEventSerializer.serialize(event)))).toEqual({
      counterId: id,
      initialValue: 10,
    });
  });

  it('ペイロードと type から同じイベントを復元する', () => {
    const payload = counterEventSerializer.serialize(event);

    expect(counterEventSerializer.deserialize(payload, 'CounterCreated', 1)).toEqual(event);
  });

  it('スキーマの変換を通した値で復元する', () => {
    const Renamed = defineEvent({
      type: 'Renamed',
      schema: z.object({ name: z.string().transform((name) => name.toUpperCase()) }),
    });
    const serializer = createEventSerializer([Renamed]);

    expect(serializer.deserialize(bytes('{"name":"alice"}'), 'Renamed', 1)).toEqual({
      type: 'Renamed',
      name: 'ALICE',
    });
  });

  it('未知のイベント型は例外を投げる', () => {
    expect(() => counterEventSerializer.deserialize(bytes('{}'), 'Unknown', 1)).toThrow(/Unknown/);
  });

  it('スキーマに適合しないペイロードは問題の箇所が分かる例外を投げる', () => {
    expect(() =>
      counterEventSerializer.deserialize(
        bytes(`{"counterId":"${id}","amount":"many"}`),
        'CounterIncremented',
        1,
      ),
    ).toThrow(/CounterIncremented[\s\S]*amount/);
  });

  it('JSON オブジェクトでないペイロードは例外を投げる', () => {
    expect(() => counterEventSerializer.deserialize(bytes('[1]'), 'CounterCreated', 1)).toThrow();
    expect(() => counterEventSerializer.deserialize(bytes('{'), 'CounterCreated', 1)).toThrow();
  });

  it('非同期のスキーマ検証は未対応として例外を投げる', () => {
    const Checked = defineEvent({
      type: 'Checked',
      schema: z.object({ name: z.string().refine(async () => true) }),
    });
    const serializer = createEventSerializer([Checked]);

    expect(() => serializer.deserialize(bytes('{"name":"a"}'), 'Checked', 1)).toThrow(/非同期/);
  });

  it('現在のスキーマバージョンは 1', () => {
    expect(counterEventSerializer.currentSchemaVersion('CounterCreated')).toBe(1);
  });
});

describe('フィールドの型', () => {
  const Scheduled = defineEvent({
    type: 'Scheduled',
    schema: z.object({
      at: z.coerce.date(),
      note: z.string().optional(),
      tags: z.array(z.string()),
    }),
  });
  type Scheduled = EventOf<typeof Scheduled>;
  const serializer = createEventSerializer([Scheduled]);

  it('Date は ISO-8601 文字列で書き込み、Date に復元する', () => {
    const event: Scheduled = {
      type: 'Scheduled',
      at: new Date('2026-06-12T09:30:15.123Z'),
      tags: ['a', 'b'],
    };

    const payload = serializer.serialize(event);

    expect(text(payload)).toBe('{"at":"2026-06-12T09:30:15.123Z","tags":["a","b"]}');
    expect(serializer.deserialize(payload, 'Scheduled', 1)).toEqual(event);
  });

  it('値のない省略可能フィールドはペイロードに含めない', () => {
    const payload = serializer.serialize({ type: 'Scheduled', at: new Date(0), tags: [] });

    expect(JSON.parse(text(payload))).not.toHaveProperty('note');
  });
});

describe('安定識別子(type / aliases)', () => {
  const UserRegistered = defineEvent({
    type: 'user.registered',
    aliases: ['UserSignedUp', 'UserRegistered'],
    schema: z.object({ name: z.string() }),
  });
  const UserWithdrawn = defineEvent({ type: 'UserWithdrawn', schema: z.object({}) });
  const serializer = createEventSerializer([UserRegistered, UserWithdrawn]);

  it('旧名(alias)で保存されたイベントも現在の type で復元する', () => {
    expect(serializer.deserialize(bytes('{"name":"alice"}'), 'UserSignedUp', 1)).toEqual({
      type: 'user.registered',
      name: 'alice',
    });
  });

  it('canonicalEventType は alias を現在の type に解決する', () => {
    expect(serializer.canonicalEventType('UserSignedUp')).toBe('user.registered');
    expect(serializer.canonicalEventType('UserRegistered')).toBe('user.registered');
  });

  it('canonicalEventType は alias でない識別子をそのまま返す', () => {
    expect(serializer.canonicalEventType('user.registered')).toBe('user.registered');
    expect(serializer.canonicalEventType('UserWithdrawn')).toBe('UserWithdrawn');
    expect(serializer.canonicalEventType('Unknown')).toBe('Unknown');
  });

  it('type が衝突すると構築時に例外を投げる', () => {
    const Duplicated = defineEvent({ type: 'user.registered', schema: z.object({}) });

    expect(() => createEventSerializer([UserRegistered, Duplicated])).toThrow(/user\.registered/);
  });

  it('alias が他のイベントの識別子と衝突すると構築時に例外を投げる', () => {
    const Conflicting = defineEvent({
      type: 'user.withdrawn',
      aliases: ['UserWithdrawn'],
      schema: z.object({}),
    });

    expect(() => createEventSerializer([UserWithdrawn, Conflicting])).toThrow(/UserWithdrawn/);
  });
});

describe('フィールドのデフォルト値(defaults)', () => {
  const PlanCreated = defineEvent({
    type: 'PlanCreated',
    schema: z.object({ name: z.string(), plan: z.string(), seats: z.number() }),
    defaults: { plan: 'FREE', seats: 0 },
  });
  const serializer = createEventSerializer([PlanCreated]);

  it('保存済みペイロードに無いフィールドはデフォルト値で補う', () => {
    expect(serializer.deserialize(bytes('{"name":"a"}'), 'PlanCreated', 1)).toEqual({
      type: 'PlanCreated',
      name: 'a',
      plan: 'FREE',
      seats: 0,
    });
  });

  it('ペイロードにあるフィールドはデフォルト値で上書きしない', () => {
    expect(
      serializer.deserialize(bytes('{"name":"a","plan":"PRO","seats":5}'), 'PlanCreated', 1),
    ).toEqual({ type: 'PlanCreated', name: 'a', plan: 'PRO', seats: 5 });
  });

  it('デフォルト値はスキーマの入力として検証・変換される', () => {
    const Tagged = defineEvent({
      type: 'Tagged',
      schema: z.object({ tag: z.string().transform((tag) => tag.toUpperCase()) }),
      defaults: { tag: 'none' },
    });

    expect(createEventSerializer([Tagged]).deserialize(bytes('{}'), 'Tagged', 1)).toEqual({
      type: 'Tagged',
      tag: 'NONE',
    });
  });
});

describe('メタデータ', () => {
  const metadata: EventMetadata = {
    correlationId: 'corr-1',
    causationId: 'cause-1',
    userId: 'user-1',
    timestamp: new Date('2026-06-12T09:30:15.123Z'),
    additionalData: { key: 'value' },
  };

  it('ミリ秒精度でラウンドトリップする', () => {
    const payload = counterEventSerializer.serializeMetadata(metadata);

    expect(counterEventSerializer.deserializeMetadata(payload)).toEqual(metadata);
  });

  it('timestamp を ISO-8601 文字列で書き込み、値のないフィールドは省略する', () => {
    const payload = counterEventSerializer.serializeMetadata({
      timestamp: new Date('2026-06-12T09:30:15.123Z'),
      additionalData: {},
    });

    expect(text(payload)).toBe('{"timestamp":"2026-06-12T09:30:15.123Z"}');
  });

  it('旧フォーマット(epoch ミリ秒の数値)の timestamp を読める', () => {
    const restored = counterEventSerializer.deserializeMetadata(
      bytes('{"correlationId":"corr-1","timestamp":1781256615123}'),
    );

    expect(restored).toEqual({
      correlationId: 'corr-1',
      timestamp: new Date(1781256615123),
      additionalData: {},
    });
  });

  it('ナノ秒精度の ISO-8601(Kotlin 版の書き込み)をミリ秒に切り捨てて読める', () => {
    const restored = counterEventSerializer.deserializeMetadata(
      bytes('{"timestamp":"2026-06-12T09:30:15.123456789Z"}'),
    );

    expect(restored.timestamp).toEqual(new Date('2026-06-12T09:30:15.123Z'));
  });

  it('null や欠けたフィールドは既定値で読む', () => {
    const restored = counterEventSerializer.deserializeMetadata(
      bytes('{"correlationId":null,"userId":"u"}'),
    );

    expect(restored).toEqual({ userId: 'u', timestamp: new Date(0), additionalData: {} });
  });

  it('解釈できない timestamp は例外を投げる', () => {
    expect(() =>
      counterEventSerializer.deserializeMetadata(bytes('{"timestamp":"yesterday"}')),
    ).toThrow(/timestamp/);
  });
});

describe('コーデック', () => {
  it('指定した PayloadCodec でペイロードとメタデータをエンコードする', () => {
    const encoded: unknown[] = [];
    const serializer = createEventSerializer([CounterCreated, CounterIncremented], {
      codec: {
        encode: (value) => {
          encoded.push(value);
          return jsonPayloadCodec.encode(value);
        },
        decode: (payload) => jsonPayloadCodec.decode(payload),
      },
    });
    const id = CounterId.generate();

    serializer.serialize({ type: 'CounterIncremented', counterId: id, amount: 1 });
    serializer.serializeMetadata({ timestamp: new Date(0), additionalData: {} });

    expect(encoded).toEqual([
      { counterId: id, amount: 1 },
      { timestamp: '1970-01-01T00:00:00.000Z' },
    ]);
  });
});
