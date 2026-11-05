import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext, tenantContext } from '@phobo/shared';
import { createApp } from '../app.js';
import { SecretsService, resourceAad } from '../secrets/secrets.service.js';

const sys = createSystemClient(systemContext('secret-e2e-setup'));
let app: Awaited<ReturnType<typeof createApp>>;
let orgId = '';
let userId = '';

beforeAll(async () => {
  app = await createApp();
  await app.init();
  const stamp = Date.now();
  const org = await sys.organization.create({ data: { name: 'Secret Test', slug: `secret-${stamp}` } });
  const user = await sys.user.create({
    data: { email: `secret-${stamp}@test.local`, passwordHash: 'test', displayName: 'Secret Test' },
  });
  orgId = org.id;
  userId = user.id;
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgId]);
  await deleteTestUsers([userId]);
  await disconnectPrisma();
});

describe('SEC-01 reveal audit', () => {
  it('reveal ghi đúng 1 audit và không chứa plain/ciphertext', async () => {
    const service = app.get(SecretsService);
    const ctx = tenantContext(orgId, userId, 'secret-e2e');
    const meta = { capability: 'mfa_secret_enc', resourceType: 'users', resourceId: userId };
    const aad = resourceAad(meta);
    const plain = 'MFA-SECRET-DO-NOT-LOG';
    const sealed = service.seal(plain, aad);

    expect(await service.reveal(ctx, sealed, meta)).toBe(plain);
    const rows = await sys.auditLog.findMany({
      where: { organizationId: orgId, action: 'secret.reveal', targetId: userId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({ capability: 'mfa_secret_enc' });
    const serialized = JSON.stringify(rows[0]);
    expect(serialized).not.toContain(plain);
    expect(serialized).not.toContain(sealed);
  });
});
