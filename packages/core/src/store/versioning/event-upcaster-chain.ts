// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/store/versioning/EventUpcasterChain.kt
import type { EventUpcaster } from './event-upcaster.ts';

/**
 * アップキャスターチェーン
 *
 * 古いバージョンのイベントを、登録されたアップキャスターで最新バージョンまで順に変換する。
 */
export type EventUpcasterChain = {
  /**
   * イベントタイプの最新バージョン
   *
   * `currentVersions` で明示したバージョンがあればそれを、なければアップキャスターの
   * toVersion の最大値を返す。どちらも無ければ 1。
   */
  getCurrentVersion(eventType: string): number;
  /** 指定バージョンのペイロードにアップキャストが必要か */
  needsUpcast(eventType: string, version: number): boolean;
  /**
   * ペイロードを最新バージョンまでアップキャストする。最新なら何もしない
   *
   * チェインに欠けているバージョンがあれば例外を投げる。
   */
  upcast(payload: string, eventType: string, version: number): string;
};

/**
 * アップキャスターチェーンを作る
 *
 * ```ts
 * const chain = createEventUpcasterChain([userRegisteredV1ToV2, userRegisteredV2ToV3], {
 *   currentVersions: { UserRegistered: 3 },
 * });
 * ```
 *
 * - アップキャスターは現在の正規識別子(イベントの `type`)で登録する
 * - `fromVersion >= toVersion` のアップキャスターや、同じ eventType + fromVersion の重複は
 *   構築時に例外を投げる
 *
 * @param options.currentVersions イベントタイプごとの最新バージョン(アップキャスターから導出される値より優先する)
 */
export function createEventUpcasterChain(
  upcasters: readonly EventUpcaster[],
  options: { readonly currentVersions?: Readonly<Record<string, number>> } = {},
): EventUpcasterChain {
  // eventType → (fromVersion → アップキャスター)
  const registry = new Map<string, Map<number, EventUpcaster>>();
  for (const upcaster of upcasters) {
    const { eventType, fromVersion, toVersion } = upcaster;
    if (fromVersion >= toVersion) {
      throw new Error(
        `fromVersion (${fromVersion}) は toVersion (${toVersion}) より小さくなければなりません`,
      );
    }
    const byVersion = registry.get(eventType) ?? new Map<number, EventUpcaster>();
    if (byVersion.has(fromVersion)) {
      throw new Error(
        `eventType '${eventType}' の fromVersion ${fromVersion} のアップキャスターが重複しています`,
      );
    }
    registry.set(eventType, byVersion.set(fromVersion, upcaster));
  }
  const explicitVersions = new Map(Object.entries(options.currentVersions ?? {}));

  const getCurrentVersion = (eventType: string): number =>
    explicitVersions.get(eventType) ??
    Math.max(1, ...[...(registry.get(eventType)?.values() ?? [])].map((u) => u.toVersion));

  return {
    getCurrentVersion,
    needsUpcast: (eventType, version) => version < getCurrentVersion(eventType),
    upcast: (payload, eventType, version) => {
      const currentVersion = getCurrentVersion(eventType);
      const byVersion = registry.get(eventType);
      if (byVersion === undefined) return payload;

      let result = payload;
      let from = version;
      while (from < currentVersion) {
        const upcaster = byVersion.get(from);
        if (upcaster === undefined) {
          const registered = [...byVersion.keys()].sort((a, b) => a - b).join(', ');
          throw new Error(
            `eventType '${eventType}' の fromVersion ${from} のアップキャスターがありません` +
              `(登録済みの fromVersion: ${registered}。${version} から ${currentVersion} への変換が必要です)`,
          );
        }
        result = upcaster.upcast(result);
        from = upcaster.toVersion;
      }
      return result;
    },
  };
}
