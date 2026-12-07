// Lint boundaries theo ARCHITECTURE-v0.2 §3 và API-BOUNDARIES-v0.2 §4.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

const rawQuerySelector =
  'MemberExpression[property.name=/^\\$?(queryRaw|executeRaw|queryRawUnsafe|executeRawUnsafe)$/]';

const rawQueryRestriction = {
  selector: rawQuerySelector,
  message: 'Cấm $queryRaw/$executeRaw ngoài packages/database/src/tooling (ARCHITECTURE §1.5).',
};
const metaLiteralRestriction = {
  selector: 'Literal[value=/facebook\\.com|fbcdn\\.net/]',
  message: 'Mọi call Meta phải qua packages/meta-adapter (ARCHITECTURE §1.2).',
};
const aiLiteralRestriction = {
  selector: 'Literal[value=/api\\.x\\.ai/]',
  message: 'Mọi call xAI phải qua packages/ai-adapter.',
};

const prismaClientRestriction = {
  paths: [
    {
      name: '@prisma/client',
      message: 'Chỉ packages/database được import @prisma/client (ARCHITECTURE §3).',
    },
  ],
  patterns: [
    {
      group: ['@prisma/client/*', '**/node_modules/.prisma/*'],
      message: 'Chỉ packages/database được import Prisma client.',
    },
  ],
};

const databaseToolingRestriction = {
  paths: [
    {
      name: '@phobo/database/testing',
      message: 'Code nghiệp vụ không được import database testing helpers.',
    },
  ],
  patterns: [
    {
      group: [
        '@phobo/database/*tooling*',
        '@phobo/database/tooling/**',
        '**/packages/database/src/tooling/**',
        '**/database/src/tooling/**',
      ],
      message: 'Code nghiệp vụ không được import database tooling.',
    },
  ],
};

const databaseClientFactoryRestriction = {
  paths: [
    {
      name: '@phobo/database',
      importNames: ['createTenantClient', 'createSystemClient'],
      message:
        'apps/** phải truy cập DB qua repository; cấm createTenantClient/createSystemClient (ARCHITECTURE §1.5).',
    },
  ],
  patterns: [
    {
      group: ['**/packages/database/src/tenant-client.*', '**/database/src/tenant-client.*'],
      message: 'apps/** không được import tenant-client trực tiếp (ARCHITECTURE §1.5).',
    },
  ],
};

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/.turbo/**', '**/coverage/**', 'pnpm-lock.yaml'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.es2022 },
      // NestJS DI cần import giá trị cho decorator metadata; báo cho rule consistent-type-imports biết.
      parserOptions: { emitDecoratorMetadata: true, experimentalDecorators: true },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  // Product code không dùng console; CLI tooling/seed được phép ghi trực tiếp ra terminal.
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}'],
    ignores: ['packages/database/src/tooling/**', 'packages/database/src/seed.ts'],
    rules: { 'no-console': 'error' },
  },
  // Chỉ packages/database được import Prisma client.
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/!(database)/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': ['error', prismaClientRestriction] },
  },
  // Product code không được phụ thuộc test/tooling helpers; integration tests được phép dùng test helpers.
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/!(database)/**/*.{ts,tsx}'],
    ignores: ['apps/api/src/__integration__/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...databaseToolingRestriction.paths, ...databaseClientFactoryRestriction.paths],
          patterns: [...databaseToolingRestriction.patterns, ...databaseClientFactoryRestriction.patterns],
        },
      ],
    },
  },
  // no-restricted-syntax: ESLint thay cả config khi block sau cùng rule, nên 3 block dưới KHÔNG được chồng file.
  // (a) Mặc định: cấm raw query (ARCHITECTURE §1.5) và cấm literal facebook.com (§1.2).
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['packages/database/src/tooling/**', 'packages/meta-adapter/**', 'packages/ai-adapter/**'],
    rules: {
      'no-restricted-syntax': ['error', rawQueryRestriction, metaLiteralRestriction, aiLiteralRestriction],
    },
  },
  // (b) tooling của database: được raw query, vẫn cấm facebook.com.
  {
    files: ['packages/database/src/tooling/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', metaLiteralRestriction, aiLiteralRestriction] },
  },
  // (c) meta-adapter: được facebook.com, vẫn cấm raw query.
  {
    files: ['packages/meta-adapter/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', rawQueryRestriction, aiLiteralRestriction] },
  },
  {
    files: ['packages/ai-adapter/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', rawQueryRestriction, metaLiteralRestriction] },
  },
  // API chỉ được chạm audit repository trong module audit; worker được phép dùng AuditWriter low-level.
  {
    files: ['apps/api/src/**/*.{ts,tsx}'],
    ignores: ['apps/api/src/audit/**', 'apps/api/src/__integration__/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          ...prismaClientRestriction,
          paths: [
            ...prismaClientRestriction.paths,
            ...databaseToolingRestriction.paths,
            ...databaseClientFactoryRestriction.paths,
            {
              name: '@phobo/database',
              importNames: ['AuditLogRepository', 'AuditLogSystemRepository'],
              message: 'apps/api phải dùng AuditService thay vì audit repository trực tiếp.',
            },
          ],
          patterns: [
            ...prismaClientRestriction.patterns,
            ...databaseToolingRestriction.patterns,
            ...databaseClientFactoryRestriction.patterns,
            {
              group: ['**/audit-log.repository.*', '**/repositories/audit-log.repository.*'],
              message: 'apps/api ngoài module audit không được import audit-log.repository trực tiếp.',
            },
          ],
        },
      ],
    },
  },
  // web không được chạm database / meta-adapter / storage.
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          ...prismaClientRestriction,
          paths: [
            ...prismaClientRestriction.paths,
            ...databaseToolingRestriction.paths,
            { name: '@phobo/database', message: 'apps/web chỉ gọi /api/v1 (API-BOUNDARIES §4).' },
            { name: '@phobo/meta-adapter', message: 'apps/web không được gọi Meta (API-BOUNDARIES §4).' },
            { name: '@phobo/ai-adapter', message: 'apps/web chỉ gọi AI qua /api/v1.' },
            { name: '@phobo/storage', message: 'apps/web không truy cập storage trực tiếp.' },
          ],
          patterns: [...prismaClientRestriction.patterns, ...databaseToolingRestriction.patterns],
        },
      ],
    },
  },
  // meta-adapter / storage không được phụ thuộc database.
  {
    files: ['packages/meta-adapter/**/*.ts', 'packages/storage/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          ...prismaClientRestriction,
          paths: [
            ...prismaClientRestriction.paths,
            ...databaseToolingRestriction.paths,
            { name: '@phobo/database', message: 'Package này không được import database (ARCHITECTURE §3).' },
          ],
          patterns: [...prismaClientRestriction.patterns, ...databaseToolingRestriction.patterns],
        },
      ],
    },
  },
);
