import { Algorithm, Version, hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const ARGON2_OPTIONS = {
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
} as const;

export async function hashPassword(plain: string): Promise<string> {
  return hash(plain, { algorithm: Algorithm.Argon2id, version: Version.V0x13, ...ARGON2_OPTIONS });
}

function verifyLegacyScrypt(plain: string, encoded: string): boolean {
  const parts = encoded.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
  const actual = scryptSync(plain, salt, expectedHex.length / 2);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export interface PasswordVerification {
  valid: boolean;
  needsRehash: boolean;
}

export async function verifyPassword(plain: string, encoded: string): Promise<PasswordVerification> {
  if (encoded.startsWith('scrypt$')) {
    const valid = verifyLegacyScrypt(plain, encoded);
    return { valid, needsRehash: valid };
  }
  if (!encoded.startsWith('$argon2id$')) return { valid: false, needsRehash: false };
  try {
    return { valid: await verify(encoded, plain), needsRehash: false };
  } catch {
    return { valid: false, needsRehash: false };
  }
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateCsrfToken(): string {
  return randomBytes(32).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a).digest();
  const db = createHash('sha256').update(b).digest();
  return timingSafeEqual(da, db);
}
