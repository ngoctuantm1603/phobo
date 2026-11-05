import { afterAll, describe, expect, it } from 'vitest';
import { createSecretBox, systemContext } from '@phobo/shared';
import { createSystemClient } from '../tenant-client.js';
import { disconnectPrisma } from '../client.js';
import { rotateSecrets } from '../tooling/rotate-secrets.js';

const sys = createSystemClient(systemContext('rotate-secrets-test'));
const ids: string[] = [];

afterAll(async () => {
  if (ids.length) await sys.user.deleteMany({ where: { id: { in: ids } } });
  await disconnectPrisma();
});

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

    for (let i = 0; i < 3; i++) {
      const row = await sys.user.create({
        data: {
          email: `rotate-${Date.now()}-${i}@test.local`,
          passwordHash: 'test',
          displayName: `Rotate ${i}`,
        },
      });
      ids.push(row.id);
      const aad = `users:${row.id}:mfa_secret_enc`;
      await sys.user.update({
        where: { id: row.id },
        data: { mfaSecretEnc: oldBox.seal(`mfa-secret-${i}`, aad) },
      });
    }

    const dry = await rotateSecrets(nextBox, false, sys);
    expect(dry.remaining).toBeGreaterThanOrEqual(3);
    expect(dry.rotated).toBe(0);

    const applied = await rotateSecrets(nextBox, true, sys);
    expect(applied.rotated).toBeGreaterThanOrEqual(3);
    expect(applied.remaining).toBe(0);

    for (const id of ids) {
      const row = await sys.user.findUniqueOrThrow({ where: { id } });
      expect(row.mfaSecretEnc).toContain('enc:v1:new:');
      expect(nextBox.open(row.mfaSecretEnc!, `users:${id}:mfa_secret_enc`).plain).toMatch(/^mfa-secret-/);
    }

    const again = await rotateSecrets(nextBox, true, sys);
    expect(again.rotated).toBe(0);
    expect(again.remaining).toBe(0);
  });
});
