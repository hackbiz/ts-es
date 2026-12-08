// npm に公開するパッケージ(packages/*)のマニフェストと公開物を検証する
//
// 公開物の検証(pnpm pack)はビルド済みの dist を見るため、`pnpm build` の後に実行する(CI は build → test の順)
import { execFile } from 'node:child_process';
import { access, readdir, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const root = new URL('../', import.meta.url);
const packageDirs = (await readdir(new URL('packages/', root), { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const manifestSchema = z.object({
  name: z.string(),
  version: z.string(),
  private: z.undefined().optional(),
  description: z.string(),
  license: z.literal('MIT'),
  type: z.literal('module'),
  repository: z.object({ type: z.literal('git'), url: z.string(), directory: z.string() }),
  engines: z.object({ node: z.string() }),
  exports: z.record(z.string(), z.unknown()),
  files: z.array(z.string()),
  publishConfig: z.object({ access: z.literal('public'), provenance: z.literal(true) }),
});

const readManifest = async (dir: string) =>
  manifestSchema.parse(
    JSON.parse(await readFile(new URL(`packages/${dir}/package.json`, root), 'utf8')),
  );

const packedFiles = async (dir: string) => {
  const { stdout } = await promisify(execFile)('pnpm', ['pack', '--dry-run', '--json'], {
    cwd: new URL(`packages/${dir}/`, root),
  });
  return z
    .object({ files: z.array(z.object({ path: z.string() })) })
    .parse(JSON.parse(stdout))
    .files.map((file) => file.path);
};

describe('公開するパッケージのマニフェスト', () => {
  it('公開するパッケージがある', () => {
    expect(packageDirs).toEqual(['core', 'kafka', 'otel', 'postgres', 'testing']);
  });

  it('すべてのパッケージのバージョンが揃っている', async () => {
    const versions = new Set(
      await Promise.all(packageDirs.map(async (dir) => (await readManifest(dir)).version)),
    );
    expect(versions.size).toBe(1);
  });

  describe.each(packageDirs)('packages/%s', (dir) => {
    it('公開の設定(provenance 付きの public)とリポジトリの場所を持つ', async () => {
      const manifest = await readManifest(dir);
      expect(manifest.name).toBe(`@ts-es/${dir}`);
      expect(manifest.repository.directory).toBe(`packages/${dir}`);
      expect(manifest.files).toEqual(expect.arrayContaining(['dist', 'src']));
    });

    it('exports の型定義と実装がビルド済みの dist にある', async () => {
      const entry = z
        .object({ types: z.string(), default: z.string() })
        .parse((await readManifest(dir)).exports['.']);
      for (const path of [entry.types, entry.default]) {
        expect(path).toMatch(/^\.\/dist\//);
        await access(new URL(`packages/${dir}/${path}`, root));
      }
    });

    it('公開物に dist・src・README・LICENSE を含み、テストを含まない', async () => {
      const files = await packedFiles(dir);
      expect(files).toEqual(
        expect.arrayContaining([
          'package.json',
          'README.md',
          'LICENSE',
          'dist/index.js',
          'dist/index.d.ts',
          'src/index.ts',
        ]),
      );
      expect(files.filter((file) => /(^|\/)(test|fixtures)\//.test(file))).toEqual([]);
    });
  });

  it('@ts-es/postgres はマイグレーション SQL を公開する', async () => {
    expect(await packedFiles('postgres')).toContain('migrations/V1__es_baseline.sql');
  });
});
