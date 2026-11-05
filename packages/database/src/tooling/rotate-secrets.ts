import { baseEnvSchema, createSecretBox, parseEnv, systemContext, type SecretBox } from '@phobo/shared';
import { createSystemClient } from '../tenant-client.js';
import type { SystemDb } from '../repositories/base.js';

export const SECRET_COLUMNS = [
  {
    model: 'users',
    column: 'mfa_secret_enc',
    aad: (id: string) => `users:${id}:mfa_secret_enc`,
  },
] as const;

export interface RotateSecretsResult {
  scanned: number;
  rotated: number;
  remaining: number;
}

export async function rotateSecrets(
  box: SecretBox,
  apply: boolean,
  db: SystemDb = createSystemClient(systemContext('rotate-secrets')),
): Promise<RotateSecretsResult> {
  let cursor: string | undefined;
  let scanned = 0;
  let rotated = 0;
  let remaining = 0;

  while (true) {
    const rows = await db.user.findMany({
      where: { mfaSecretEnc: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: 'asc' },
      take: 100,
      select: { id: true, mfaSecretEnc: true },
    });
    if (rows.length === 0) break;

    for (const row of rows) {
      if (!row.mfaSecretEnc) continue;
      scanned++;
      if (!box.needsRotation(row.mfaSecretEnc)) continue;
      const aad = SECRET_COLUMNS[0].aad(row.id);
      const { plain } = box.open(row.mfaSecretEnc, aad);
      if (!apply) {
        remaining++;
        continue;
      }
      const resealed = box.seal(plain, aad);
      await db.user.update({ where: { id: row.id }, data: { mfaSecretEnc: resealed } });
      rotated++;
    }

    cursor = rows.at(-1)?.id;
    if (rows.length < 100) break;
  }

  if (apply) {
    remaining = await countNeedsRotation(box, db);
  }
  return { scanned, rotated, remaining };
}

async function countNeedsRotation(box: SecretBox, db: SystemDb): Promise<number> {
  let cursor: string | undefined;
  let remaining = 0;
  while (true) {
    const rows = await db.user.findMany({
      where: { mfaSecretEnc: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: 'asc' },
      take: 100,
      select: { id: true, mfaSecretEnc: true },
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      if (row.mfaSecretEnc && box.needsRotation(row.mfaSecretEnc)) remaining++;
    }
    cursor = rows.at(-1)?.id;
    if (rows.length < 100) break;
  }
  return remaining;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const apply = args.has('--apply');
  const dryRun = args.has('--dry-run');
  if (apply === dryRun) throw new Error('Chọn đúng một: --dry-run hoặc --apply');

  const env = parseEnv(baseEnvSchema, process.env);
  const activeKid = env.PHOBO_MASTER_KEYS.keys().next().value as string | undefined;
  if (!activeKid) throw new Error('PHOBO_MASTER_KEYS không có active kid');
  const box = createSecretBox(env.PHOBO_MASTER_KEYS, activeKid);
  const result = await rotateSecrets(box, apply);
  // Chỉ số lượng, không bao giờ log plaintext/ciphertext.
  console.log(
    `rotate-secrets ${apply ? 'apply' : 'dry-run'}: scanned=${result.scanned} rotated=${result.rotated} remaining=${result.remaining}`,
  );
}

if (process.argv[1]?.endsWith('rotate-secrets.ts') || process.argv[1]?.endsWith('rotate-secrets.js')) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'rotate-secrets failed');
    process.exitCode = 1;
  });
}
