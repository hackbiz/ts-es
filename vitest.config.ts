import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    // パッケージ間の import をビルド前のソースで解決する(tsconfig.json の paths と揃える)。
    // dist とソースが混在すると raise シグナルのクラスが二重に読み込まれるため、必ずソースに寄せる
    alias: [
      { find: /^@ts-es\/core$/, replacement: source('./packages/core/src/index.ts') },
      { find: /^@ts-es\/kafka$/, replacement: source('./packages/kafka/src/index.ts') },
      { find: /^@ts-es\/otel$/, replacement: source('./packages/otel/src/index.ts') },
      { find: /^@ts-es\/postgres$/, replacement: source('./packages/postgres/src/index.ts') },
      { find: /^@ts-es\/testing$/, replacement: source('./packages/testing/src/index.ts') },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'examples/*/test/**/*.test.ts', 'test/**/*.test.ts'],
    typecheck: {
      enabled: true,
      include: ['packages/*/test/**/*.test-d.ts'],
      tsconfig: './tsconfig.json',
    },
  },
});
