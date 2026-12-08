// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testing/DockerRequired.kt
// (移植元に専用テストはない。CI の判定とコンテナランタイムの検出を検証する)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dockerTestsEnabled } from '../src/index.ts';

const { getContainerRuntimeClient } = vi.hoisted(() => ({ getContainerRuntimeClient: vi.fn() }));
vi.mock('testcontainers', () => ({ getContainerRuntimeClient }));

afterEach(() => {
  vi.unstubAllEnvs();
  getContainerRuntimeClient.mockReset();
});

describe('dockerTestsEnabled', () => {
  it('CI=true なら Docker の状態に関わらず true(壊れていればテスト失敗として表面化させる)', async () => {
    vi.stubEnv('CI', 'true');
    getContainerRuntimeClient.mockRejectedValue(new Error('no runtime'));

    expect(await dockerTestsEnabled()).toBe(true);
    expect(getContainerRuntimeClient).not.toHaveBeenCalled();
  });

  it('CI 以外ではコンテナランタイムが見つかれば true', async () => {
    vi.stubEnv('CI', undefined);
    getContainerRuntimeClient.mockResolvedValue({});

    expect(await dockerTestsEnabled()).toBe(true);
  });

  it('CI 以外ではコンテナランタイムが見つからなければ false', async () => {
    vi.stubEnv('CI', 'false');
    getContainerRuntimeClient.mockRejectedValue(
      new Error('Could not find a working container runtime strategy'),
    );

    expect(await dockerTestsEnabled()).toBe(false);
  });
});
