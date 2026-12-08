// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testing/DockerRequired.kt

/**
 * Docker(コンテナランタイム)を使うテストを実行するかどうか
 *
 * Testcontainers を使う統合テストを、Docker が起動していないローカル環境ではスキップするために使う。
 *
 * ```ts
 * describe.runIf(await dockerTestsEnabled())('PostgresEventStore', () => { … });
 * ```
 *
 * - CI(`CI=true`)では Docker の状態に関わらず常に true。Docker が壊れていれば、隠れたスキップではなく
 *   テストの失敗として表面化させる
 * - それ以外では Testcontainers がコンテナランタイムを見つけられれば true
 *
 * `testcontainers` は optional な peer dependency。インストールされていなければ false を返す。
 */
export async function dockerTestsEnabled(): Promise<boolean> {
  if (process.env.CI === 'true') return true;
  try {
    const { getContainerRuntimeClient } = await import('testcontainers');
    await getContainerRuntimeClient();
    return true;
  } catch {
    return false;
  }
}
