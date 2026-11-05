import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// Acceptance DB-00: lint boundary phải FAIL khi vi phạm (ARCHITECTURE-v0.2 §3, §1.2, §1.5).
const eslint = new ESLint({ cwd: process.cwd() });
// Fixture chứa literal bị cấm; ghép chuỗi để file test này không tự vi phạm rule.
const META_HOST = ['graph', 'facebook', 'com'].join('.');

async function lintAt(filePath: string, code: string) {
  const [res] = await eslint.lintText(code, { filePath });
  return res?.messages.map((m) => `${m.ruleId}: ${m.message}`) ?? [];
}

describe('lint boundaries', () => {
  it('apps/api không được import @prisma/client', async () => {
    const msgs = await lintAt(
      'apps/api/src/x.ts',
      "import { PrismaClient } from '@prisma/client';\nexport const p = PrismaClient;\n",
    );
    expect(msgs.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
  });
  it('packages/database được import @prisma/client', async () => {
    const msgs = await lintAt(
      'packages/database/src/x.ts',
      "import { PrismaClient } from '@prisma/client';\nexport const p = PrismaClient;\n",
    );
    expect(msgs.some((m) => m.startsWith('no-restricted-imports'))).toBe(false);
  });
  it('raw query ngoài tooling bị cấm', async () => {
    const msgs = await lintAt(
      'apps/api/src/y.ts',
      'declare const db: { $queryRaw: (s: string) => unknown };\nexport const r = db.$queryRaw("SELECT 1");\n',
    );
    expect(msgs.some((m) => m.includes('$queryRaw'))).toBe(true);
  });
  it('apps/web không được import @phobo/database', async () => {
    const msgs = await lintAt(
      'apps/web/src/z.ts',
      "import { getBasePrisma } from '@phobo/database';\nexport const g = getBasePrisma;\n",
    );
    expect(msgs.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
  });
  it('literal host Meta ngoài meta-adapter bị cấm', async () => {
    const fixture = `export const u = 'https://${META_HOST}/v26.0/me';\n`;
    const msgs = await lintAt('apps/worker/src/w.ts', fixture);
    expect(msgs.some((m) => m.includes('meta-adapter'))).toBe(true);
    const ok = await lintAt('packages/meta-adapter/src/w.ts', fixture);
    expect(ok.some((m) => m.includes('meta-adapter'))).toBe(false);
  });
  it('apps/api ngoài audit module không được import audit repository trực tiếp', async () => {
    const named = await lintAt(
      'apps/api/src/auth/x.ts',
      "import { AuditLogRepository } from '@phobo/database';\nexport const r = AuditLogRepository;\n",
    );
    expect(named.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
    const relative = await lintAt(
      'apps/api/src/org/x.ts',
      "import { AuditLogRepository } from '../../../../packages/database/src/repositories/audit-log.repository.js';\nexport const r = AuditLogRepository;\n",
    );
    expect(relative.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
    const allowed = await lintAt(
      'apps/api/src/audit/x.ts',
      "import { AuditLogRepository } from '@phobo/database';\nexport const r = AuditLogRepository;\n",
    );
    expect(allowed.some((m) => m.startsWith('no-restricted-imports'))).toBe(false);
  });
  it('apps không được import database testing/tooling', async () => {
    const testing = await lintAt(
      'apps/api/src/testing-leak.ts',
      "import { deleteTestUsers } from '@phobo/database/testing';\nexport const x = deleteTestUsers;\n",
    );
    expect(testing.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
    const tooling = await lintAt(
      'apps/worker/src/tooling-leak.ts',
      "import { rotateSecrets } from '../../../packages/database/src/tooling/rotate-secrets.js';\nexport const x = rotateSecrets;\n",
    );
    expect(tooling.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
    const siblingTooling = await lintAt(
      'packages/shared/src/tooling-leak.ts',
      "import { claimOutboxBatch } from '../../database/src/tooling/claim.js';\nexport const x = claimOutboxBatch;\n",
    );
    expect(siblingTooling.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
  });
  it('apps không được bypass repository bằng createTenantClient/createSystemClient', async () => {
    for (const name of ['createTenantClient', 'createSystemClient']) {
      const api = await lintAt(
        'apps/api/src/repository-bypass.ts',
        'import { ' + name + " } from '@phobo/database';\nexport const x = " + name + ';\n',
      );
      expect(
        api.some((m) => m.startsWith('no-restricted-imports')),
        name,
      ).toBe(true);
      const worker = await lintAt(
        'apps/worker/src/repository-bypass.ts',
        'import { ' + name + " } from '@phobo/database';\nexport const x = " + name + ';\n',
      );
      expect(
        worker.some((m) => m.startsWith('no-restricted-imports')),
        name,
      ).toBe(true);
    }
    const relative = await lintAt(
      'apps/api/src/repository-bypass-relative.ts',
      "import { createTenantClient } from '../../../packages/database/src/tenant-client.js';\nexport const x = createTenantClient;\n",
    );
    expect(relative.some((m) => m.startsWith('no-restricted-imports'))).toBe(true);
    const integration = await lintAt(
      'apps/api/src/__integration__/allowed.ts',
      "import { createSystemClient } from '@phobo/database';\nexport const x = createSystemClient;\n",
    );
    expect(integration.some((m) => m.startsWith('no-restricted-imports'))).toBe(false);
  });
  it('console bị cấm trong product code nhưng database tooling được phép', async () => {
    const app = await lintAt('apps/api/src/console.ts', "console.log('x');\n");
    expect(app.some((m) => m.startsWith('no-console'))).toBe(true);
    const tooling = await lintAt('packages/database/src/tooling/console.ts', "console.log('x');\n");
    expect(tooling.some((m) => m.startsWith('no-console'))).toBe(false);
  });
});
