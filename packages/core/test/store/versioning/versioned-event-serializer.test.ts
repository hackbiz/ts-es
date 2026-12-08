// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/versioning/VersionedEventSerializerTest.kt
//
// 移植元は beforeEach で作ったチェインへ後から register する。TS 版のチェインはイミュータブルなので、
// 各テストでチェインを作ってからシリアライザを作る
import { describe, expect, it } from 'vitest';
import {
  type CounterCreated,
  CounterId,
  type CounterIncremented,
  counterEventSerializer,
} from '../../../../testing/fixtures/counter.ts';
import {
  createEventUpcasterChain,
  createVersionedEventSerializer,
  type EventSerializer,
  type EventUpcaster,
  eventMetadata,
  jsonObjectUpcaster,
  type StoredEvent,
} from '../../../src/index.ts';

const delegate = counterEventSerializer;

const created = (initialValue: number): CounterCreated => ({
  type: 'CounterCreated',
  counterId: CounterId.generate(),
  initialValue,
});

/** CounterCreated のペイロード文字列を置換するアップキャスター */
const replacing = (
  fromVersion: number,
  toVersion: number,
  search: string,
  replacement: string,
): EventUpcaster => ({
  eventType: 'CounterCreated',
  fromVersion,
  toVersion,
  upcast: (oldPayload) => oldPayload.replace(search, replacement),
});

const versioned = (...upcasters: readonly EventUpcaster[]) =>
  createVersionedEventSerializer(delegate, createEventUpcasterChain(upcasters));

const encode = (json: string) => new TextEncoder().encode(json);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const storedEvent = (payload: Uint8Array, schemaVersion: number): StoredEvent => ({
  eventId: crypto.randomUUID(),
  aggregateId: 'agg-1',
  aggregateType: 'Counter',
  eventType: 'CounterCreated',
  payload,
  metadata: encode('{}'),
  occurredAt: new Date(),
  globalPosition: 1,
  aggregateVersion: 1,
  schemaVersion,
});

describe('createVersionedEventSerializer', () => {
  describe('serialize', () => {
    it('delegate に委譲されること', () => {
      const event = created(10);

      expect(versioned().serialize(event)).toEqual(delegate.serialize(event));
    });
  });

  describe('serializeMetadata', () => {
    it('delegate に委譲されること', () => {
      const metadata = eventMetadata({ correlationId: 'corr-1' });

      expect(versioned().serializeMetadata(metadata)).toEqual(delegate.serializeMetadata(metadata));
    });
  });

  describe('deserializeMetadata', () => {
    it('delegate に委譲されること', () => {
      const json = delegate.serializeMetadata(eventMetadata({ correlationId: 'corr-1' }));

      expect(versioned().deserializeMetadata(json).correlationId).toBe('corr-1');
    });
  });

  describe('deserialize(payload, eventType, schemaVersion)', () => {
    it('アップキャスター未登録の場合はそのままデシリアライズ', () => {
      const event = created(42);

      const result = versioned().deserialize(delegate.serialize(event), 'CounterCreated', 1);

      expect(result).toEqual(event);
    });

    it('schemaVersion=1 のペイロードにアップキャストを適用すること', () => {
      const serializer = versioned(replacing(1, 2, '"initialValue":0', '"initialValue":99'));

      const result = serializer.deserialize(delegate.serialize(created(0)), 'CounterCreated', 1);

      expect(result).toMatchObject({ type: 'CounterCreated', initialValue: 99 });
    });

    it('指定バージョンからアップキャストすること', () => {
      const serializer = versioned(
        replacing(1, 2, '"initialValue":0', '"initialValue":50'),
        replacing(2, 3, '"initialValue":50', '"initialValue":100'),
      );
      const json = delegate.serialize(created(0));

      // v1 から v3 まで: 0 → 50 → 100
      expect(serializer.deserialize(json, 'CounterCreated', 1)).toMatchObject({
        initialValue: 100,
      });

      // v2 から v3 まで: 50 → 100
      const v2Json = encode(decode(json).replace('"initialValue":0', '"initialValue":50'));
      expect(serializer.deserialize(v2Json, 'CounterCreated', 2)).toMatchObject({
        initialValue: 100,
      });
    });

    it('旧識別子(alias)で保存されたイベントに新名登録のアップキャスターが適用されること', () => {
      // defineEvent の aliases: ['LegacyCounterCreated'] を模す
      const aliasAware: EventSerializer = {
        ...delegate,
        canonicalEventType: (storedEventType) =>
          storedEventType === 'LegacyCounterCreated' ? 'CounterCreated' : storedEventType,
      };
      // アップキャスターは現在の正規識別子(新名)で登録されている
      const serializer = createVersionedEventSerializer(
        aliasAware,
        createEventUpcasterChain([replacing(1, 2, '"initialValue":0', '"initialValue":77')]),
      );

      // 旧識別子で保存されたイベントにもアップキャスターが効く
      const result = serializer.deserialize(
        delegate.serialize(created(0)),
        'LegacyCounterCreated',
        1,
      );

      expect(result).toMatchObject({ type: 'CounterCreated', initialValue: 77 });
    });

    it('jsonObjectUpcaster で木構造ベースのアップキャストができること', () => {
      const serializer = versioned(
        jsonObjectUpcaster({
          eventType: 'CounterCreated',
          fromVersion: 1,
          toVersion: 2,
          upcast: (tree) => ({ ...tree, initialValue: 88 }),
        }),
      );

      const result = serializer.deserialize(delegate.serialize(created(0)), 'CounterCreated', 1);

      expect(result).toMatchObject({ initialValue: 88 });
    });

    it('最新バージョンではアップキャストがスキップされること', () => {
      const serializer = versioned(replacing(1, 2, '"initialValue":42', '"initialValue":0'));

      // v2(最新)としてデシリアライズ → アップキャスト不要
      const result = serializer.deserialize(delegate.serialize(created(42)), 'CounterCreated', 2);

      expect(result).toMatchObject({ initialValue: 42 });
    });

    it('他のイベントタイプのアップキャスターは適用されないこと', () => {
      const serializer = versioned(replacing(1, 2, '"amount":5', '"amount":500'));
      const event: CounterIncremented = {
        type: 'CounterIncremented',
        counterId: CounterId.generate(),
        amount: 5,
      };

      const result = serializer.deserialize(delegate.serialize(event), 'CounterIncremented', 1);

      expect(result).toEqual(event);
    });
  });

  describe('deserializeStoredEvent', () => {
    it('StoredEvent からバージョン付きデシリアライズ', () => {
      const serializer = versioned(replacing(1, 2, '"initialValue":0', '"initialValue":77'));

      const result = serializer.deserializeStoredEvent(
        storedEvent(delegate.serialize(created(0)), 1),
      );

      expect(result).toMatchObject({ initialValue: 77 });
    });

    it('StoredEvent が最新バージョンならアップキャスト不要', () => {
      const serializer = versioned(replacing(1, 2, '"initialValue":42', '"initialValue":0'));

      const result = serializer.deserializeStoredEvent(
        storedEvent(delegate.serialize(created(42)), 2),
      );

      expect(result).toMatchObject({ initialValue: 42 });
    });
  });

  describe('currentSchemaVersion', () => {
    it('チェインに委譲されること', () => {
      const serializer = versioned({
        eventType: 'CounterCreated',
        fromVersion: 1,
        toVersion: 3,
        upcast: (oldPayload) => oldPayload,
      });

      expect(serializer.currentSchemaVersion('CounterCreated')).toBe(3);
      expect(serializer.currentSchemaVersion('UnknownEvent')).toBe(1);
    });
  });

  describe('canonicalEventType', () => {
    it('delegate に委譲されること', () => {
      const aliasAware: EventSerializer = {
        ...delegate,
        canonicalEventType: (storedEventType) => `canonical:${storedEventType}`,
      };
      const serializer = createVersionedEventSerializer(aliasAware, createEventUpcasterChain([]));

      expect(serializer.canonicalEventType('Legacy')).toBe('canonical:Legacy');
    });
  });
});
