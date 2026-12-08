// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/versioning/EventUpcasterChainTest.kt
//
// 移植元のチェインは register で後から登録するミュータブルなクラス。TS 版は構築時に受け取る
// イミュータブルなオブジェクトのため、登録時のエラーは構築時のエラーとして検証する
import { describe, expect, it } from 'vitest';
import { createEventUpcasterChain, type EventUpcaster } from '../../../src/index.ts';

const testUpcaster = (
  eventType: string,
  fromVersion: number,
  toVersion: number,
  transform: (payload: string) => string,
): EventUpcaster => ({ eventType, fromVersion, toVersion, upcast: transform });

const identity = (payload: string) => payload;

describe('createEventUpcasterChain', () => {
  describe('構築時の検証', () => {
    it('fromVersion > toVersion の場合はエラー', () => {
      expect(() => createEventUpcasterChain([testUpcaster('TestEvent', 2, 1, identity)])).toThrow(
        'fromVersion (2) は toVersion (1) より小さくなければなりません',
      );
    });

    it('fromVersion == toVersion の場合はエラー', () => {
      expect(() => createEventUpcasterChain([testUpcaster('TestEvent', 1, 1, identity)])).toThrow(
        'fromVersion (1) は toVersion (1) より小さくなければなりません',
      );
    });

    it('同一 eventType + fromVersion の重複登録はエラー', () => {
      expect(() =>
        createEventUpcasterChain([
          testUpcaster('TestEvent', 1, 2, identity),
          testUpcaster('TestEvent', 1, 2, identity),
        ]),
      ).toThrow("eventType 'TestEvent' の fromVersion 1 のアップキャスターが重複しています");
    });
  });

  describe('getCurrentVersion', () => {
    it('未登録イベントタイプは 1 を返す', () => {
      expect(createEventUpcasterChain([]).getCurrentVersion('UnknownEvent')).toBe(1);
    });

    it('登録済みの場合は toVersion の最大値を返す', () => {
      const chain = createEventUpcasterChain([testUpcaster('TestEvent', 1, 2, identity)]);

      expect(chain.getCurrentVersion('TestEvent')).toBe(2);
    });

    it('チェイン登録時は toVersion の最大値を返す', () => {
      const chain = createEventUpcasterChain([
        testUpcaster('TestEvent', 1, 2, identity),
        testUpcaster('TestEvent', 2, 3, identity),
      ]);

      expect(chain.getCurrentVersion('TestEvent')).toBe(3);
    });

    it('currentVersions による明示的なバージョン指定', () => {
      const chain = createEventUpcasterChain([], { currentVersions: { TestEvent: 5 } });

      expect(chain.getCurrentVersion('TestEvent')).toBe(5);
    });

    it('currentVersions が登録済みアップキャスターより優先される', () => {
      const chain = createEventUpcasterChain([testUpcaster('TestEvent', 1, 2, identity)], {
        currentVersions: { TestEvent: 10 },
      });

      expect(chain.getCurrentVersion('TestEvent')).toBe(10);
    });
  });

  describe('needsUpcast', () => {
    const chain = createEventUpcasterChain([testUpcaster('TestEvent', 1, 2, identity)]);

    it('最新バージョンなら false', () => {
      expect(chain.needsUpcast('TestEvent', 2)).toBe(false);
    });

    it('古いバージョンなら true', () => {
      expect(chain.needsUpcast('TestEvent', 1)).toBe(true);
    });

    it('未登録イベントタイプは false', () => {
      expect(chain.needsUpcast('UnknownEvent', 1)).toBe(false);
    });
  });

  describe('upcast', () => {
    it('単一アップキャスト(v1→v2)', () => {
      const chain = createEventUpcasterChain([
        testUpcaster('TestEvent', 1, 2, (payload) =>
          payload.replace('"version":1', '"version":2,"newField":"default"'),
        ),
      ]);

      expect(chain.upcast('{"version":1,"name":"test"}', 'TestEvent', 1)).toBe(
        '{"version":2,"newField":"default","name":"test"}',
      );
    });

    it('チェインアップキャスト(v1→v2→v3)', () => {
      const chain = createEventUpcasterChain([
        testUpcaster('TestEvent', 1, 2, (payload) => payload.replace('"v":1', '"v":2')),
        testUpcaster('TestEvent', 2, 3, (payload) => payload.replace('"v":2', '"v":3')),
      ]);

      expect(chain.upcast('{"v":1}', 'TestEvent', 1)).toBe('{"v":3}');
    });

    it('アップキャスト不要(既に最新バージョン)', () => {
      const chain = createEventUpcasterChain([
        testUpcaster('TestEvent', 1, 2, (payload) => payload.replace('old', 'new')),
      ]);
      const original = '{"data":"unchanged"}';

      expect(chain.upcast(original, 'TestEvent', 2)).toBe(original);
    });

    it('未登録イベントタイプはそのまま返す', () => {
      const original = '{"data":"test"}';

      expect(createEventUpcasterChain([]).upcast(original, 'UnknownEvent', 1)).toBe(original);
    });

    it('チェインにギャップがある場合はエラー', () => {
      // v2→v3 のアップキャスターが欠落
      const chain = createEventUpcasterChain([
        testUpcaster('TestEvent', 1, 2, identity),
        testUpcaster('TestEvent', 3, 4, identity),
      ]);

      expect(() => chain.upcast('{"data":"test"}', 'TestEvent', 1)).toThrow(
        "eventType 'TestEvent' の fromVersion 2 のアップキャスターがありません" +
          '(登録済みの fromVersion: 1, 3。1 から 4 への変換が必要です)',
      );
    });

    it('複数イベントタイプの独立管理', () => {
      const chain = createEventUpcasterChain([
        testUpcaster('EventA', 1, 2, (payload) => payload.replace('"type":"A"', '"type":"A_v2"')),
        testUpcaster('EventB', 1, 2, (payload) => payload.replace('"type":"B"', '"type":"B_v2"')),
      ]);

      expect(chain.upcast('{"type":"A"}', 'EventA', 1)).toBe('{"type":"A_v2"}');
      expect(chain.upcast('{"type":"B"}', 'EventB', 1)).toBe('{"type":"B_v2"}');
    });
  });
});
