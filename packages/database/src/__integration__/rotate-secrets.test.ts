import { afterAll, describe, expect, it } from 'vitest';
import { createSecretBox, systemContext } from '@phobo/shared';
import { createSystemClient } from '../tenant-client.js';
import { disconnectPrisma } from '../client.js';
import { deleteTestOrgs, deleteTestUsers } from '../testing/index.js';
import { rotateSecrets } from '../tooling/rotate-secrets.js';
import type { Prisma } from '../generated/prisma/client.js';

const sys = createSystemClient(systemContext('rotate-secrets-test'));
const ids: string[] = [];
const targetIds: string[] = [];
const orgIds: string[] = [];

afterAll(async () => {
  await deleteTestOrgs(orgIds);
  await deleteTestUsers(ids);
  await disconnectPrisma();
});

function scopedToOrg(organizationId: string) {
  const users = new Proxy(sys.user, {
    get(target, property) {
      if (property === 'findMany') {
        return (args: Prisma.UserFindManyArgs = {}) =>
          sys.user.findMany({
            ...args,
            where: {
              AND: [args.where ?? {}, { memberships: { some: { organizationId } } }],
            },
          });
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  return new Proxy(sys, {
    get(target, property) {
      if (property === 'user') return users;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describe('rotate-secrets', () => {
  it('dry-run đếm đúng; apply chuyển kid cũ sang mới; lần 2 = 0', async () => {
    const oldKey = Buffer.alloc(32, 7);
    const newKey = Buffer.alloc(32, 9);
    const oldBox = createSecretBox(new Map([['old', oldKey]]), 'old');
    const nextBox = createSecretBox(
      new Map([
        ['new', newKey],
        ['old', oldKey],
      ]),
      'new',
    );

    const targetOrg = await sys.organization.create({
      data: { name: 'Rotate secrets target', slug: `rotate-target-${Date.now()}` },
    });
    const noiseOrg = await sys.organization.create({
      data: { name: 'Rotate secrets noise', slug: `rotate-noise-${Date.now()}` },
    });
    orgIds.push(targetOrg.id, noiseOrg.id);

    for (let i = 0; i < 3; i++) {
      const row = await sys.user.create({
        data: {
          email: `rotate-${Date.now()}-${i}@test.local`,
          passwordHash: 'test',
          displayName: `Rotate ${i}`,
        },
      });
      ids.push(row.id);
      targetIds.push(row.id);
      await sys.membership.create({
        data: { organizationId: targetOrg.id, userId: row.id, role: 'viewer', acceptedAt: new Date() },
      });
      const aad = `users:${row.id}:mfa_secret_enc`;
      await sys.user.update({
        where: { id: row.id },
        data: { mfaSecretEnc: oldBox.seal(`mfa-secret-${i}`, aad) },
      });
    }

    const noise = await sys.user.create({
      data: {
        email: `rotate-noise-${Date.now()}@test.local`,
        passwordHash: 'test',
        displayName: 'Rotate noise',
      },
    });
    ids.push(noise.id);
    await sys.membership.create({
      data: { organizationId: noiseOrg.id, userId: noise.id, role: 'viewer', acceptedAt: new Date() },
    });
    await sys.user.update({
      where: { id: noise.id },
      data: { mfaSecretEnc: oldBox.seal('noise-secret', `users:${noise.id}:mfa_secret_enc`) },
    });

    const scopedDb = scopedToOrg(targetOrg.id);
    const dry = await rotateSecrets(nextBox, false, scopedDb);
    expect(dry.scanned).toBe(3);
    expect(dry.remaining).toBe(3);
    expect(dry.rotated).toBe(0);

    const applied = await rotateSecrets(nextBox, true, scopedDb);
    expect(applied.scanned).toBe(3);
    expect(applied.rotated).toBe(3);
    expect(applied.remaining).toBe(0);

    for (const id of targetIds) {
      const row = await sys.user.findUniqueOrThrow({ where: { id } });
      expect(row.mfaSecretEnc).toContain('enc:v1:new:');
      expect(nextBox.open(row.mfaSecretEnc!, `users:${id}:mfa_secret_enc`).plain).toMatch(/^mfa-secret-/);
    }

    const untouchedNoise = await sys.user.findUniqueOrThrow({ where: { id: noise.id } });
    expect(untouchedNoise.mfaSecretEnc).toContain('enc:v1:old:');

    const again = await rotateSecrets(nextBox, true, scopedDb);
    expect(again.scanned).toBe(3);
    expect(again.rotated).toBe(0);
    expect(again.remaining).toBe(0);
  });
});
