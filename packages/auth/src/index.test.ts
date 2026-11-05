import { randomBytes, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ARGON2_OPTIONS,
  generateCsrfToken,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  safeEqual,
  verifyPassword,
} from './index.js';

describe('@phobo/auth', () => {
  it('hash/verify argon2id đúng tham số', async () => {
    const encoded = await hashPassword('Correct Horse Battery Staple!');
    expect(encoded).toContain('$argon2id$v=19$m=65536,t=3,p=1$');
    expect((await verifyPassword('Correct Horse Battery Staple!', encoded)).valid).toBe(true);
    expect((await verifyPassword('wrong', encoded)).valid).toBe(false);
    expect(ARGON2_OPTIONS.memoryCost).toBe(65_536);
  });

  it('verify scrypt cũ và yêu cầu rehash', async () => {
    const salt = randomBytes(16).toString('hex');
    const hash = `scrypt$${salt}$${scryptSync('legacy-pass', salt, 32).toString('hex')}`;
    expect(await verifyPassword('legacy-pass', hash)).toEqual({ valid: true, needsRehash: true });
    expect((await verifyPassword('wrong', hash)).valid).toBe(false);
  });

  it('session/csrf token đủ entropy và hash ổn định', () => {
    const session = generateSessionToken();
    const csrf = generateCsrfToken();
    expect(Buffer.from(session, 'base64url')).toHaveLength(32);
    expect(Buffer.from(csrf, 'base64url')).toHaveLength(32);
    expect(hashSessionToken(session)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSessionToken(session)).toBe(hashSessionToken(session));
  });

  it('safeEqual không phụ thuộc độ dài chuỗi', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
