import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('auth-mfa-e2e'));
const stamp = Date.now();
const email = `mfa-owner-${stamp}@test.local`;
const password = 'MFA-E2E-Test-Password!';
let orgId = '';
let userId = '';
let app: Awaited<ReturnType<typeof createApp>>;

function cookies(setCookie: string | string[] | undefined): string {
  const lines = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return lines.map((line) => line.split(';', 1)[0]).join('; ');
}

function totp(secret: string, time = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const decoded: number[] = [];
  for (const letter of secret.toUpperCase().replace(/=+$/, '')) {
    value = (value << 5) | alphabet.indexOf(letter);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      decoded.push((value >> bits) & 255);
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30_000)));
  const digest = createHmac('sha1', Buffer.from(decoded)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  const value31 = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value31).padStart(6, '0');
}

beforeAll(async () => {
  process.env.MFA_ENFORCE = 'true';
  app = await createApp();
  await app.init();
  const org = await sys.organization.create({
    data: { name: 'MFA E2E', slug: `mfa-e2e-${stamp}` },
  });
  orgId = org.id;
  const user = await sys.user.create({
    data: { email, passwordHash: await hashPassword(password), displayName: 'MFA E2E Owner' },
  });
  userId = user.id;
  await sys.membership.create({
    data: { organizationId: orgId, userId, role: 'owner', acceptedAt: new Date() },
  });
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgId]);
  await deleteTestUsers([userId]);
  await disconnectPrisma();
  process.env.MFA_ENFORCE = 'false';
});

describe('AUTH-02 MFA owner enrollment and login', () => {
  it('blocks owner endpoints until TOTP setup, then requires login challenge', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password },
    });
    expect(first.statusCode).toBe(200);
    const authCookie = cookies(first.headers['set-cookie']);
    const csrf = first.json<{ csrfToken: string }>().csrfToken;
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: authCookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json<{ mfa_enabled: boolean; mfa_required: boolean }>().mfa_enabled).toBe(false);
    expect(me.json<{ mfa_required: boolean }>().mfa_required).toBe(true);

    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-org',
      headers: { cookie: authCookie, 'x-csrf-token': csrf },
      payload: { organizationId: orgId },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json<{ error: { code: string } }>().error.code).toBe('MFA_REQUIRED');

    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/setup',
      headers: { cookie: authCookie, 'x-csrf-token': csrf },
    });
    expect(setup.statusCode).toBe(200);
    const body = setup.json<{ secret_base32: string; otpauth_uri: string }>();
    expect(body.secret_base32).toMatch(/^[A-Z2-7]{32,}$/);
    expect(body.otpauth_uri).toContain('otpauth://totp/');
    const consumedCode = totp(body.secret_base32);
    const verify = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      headers: { cookie: authCookie, 'x-csrf-token': csrf },
      payload: { code: consumedCode },
    });
    expect(verify.statusCode).toBe(200);
    const updated = await sys.user.findUniqueOrThrow({ where: { id: userId } });
    expect(updated.mfaEnabled).toBe(true);

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password },
    });
    expect(second.statusCode).toBe(202);
    expect(second.json<{ mfa_required: boolean }>().mfa_required).toBe(true);
    const pendingCookie = cookies(second.headers['set-cookie']);
    expect(pendingCookie).toContain('phobo_mfa=');
    expect(pendingCookie).not.toMatch(/phobo_sid=[^;\s]+/);
    const pendingMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: pendingCookie },
    });
    expect(pendingMe.statusCode).toBe(401);

    // The setup code was consumed in its time step, so wait-free replay must fail.
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/challenge',
      headers: { cookie: pendingCookie },
      payload: { code: consumedCode },
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json<{ error: { code: string } }>().error.code).toBe('MFA_CODE_INVALID');

    const challenge = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/challenge',
      headers: { cookie: pendingCookie },
      payload: { code: totp(body.secret_base32, Date.now() + 30_000) },
    });
    expect(challenge.statusCode).toBe(200);
    const sessionCookie = cookies(challenge.headers['set-cookie']);
    expect(sessionCookie).toMatch(/phobo_sid=[^;\s]+/);
    const verifiedMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: sessionCookie },
    });
    expect(verifiedMe.statusCode).toBe(200);

    const loginAudit = await sys.auditLog.findFirstOrThrow({
      where: { organizationId: orgId, action: 'auth.login', actorUserId: userId },
      orderBy: { createdAt: 'desc' },
    });
    expect(loginAudit.payload).toMatchObject({ userId, organizationId: orgId, mfa: true });
    const verifiedSession = await sys.session.findFirstOrThrow({
      where: { userId, organizationId: orgId, mfaVerifiedAt: { not: null } },
      orderBy: { createdAt: 'desc' },
    });
    expect(verifiedSession.mfaVerifiedAt).not.toBeNull();

    const third = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password },
    });
    expect(third.statusCode).toBe(202);
    const rateLimitedCookie = cookies(third.headers['set-cookie']);
    const rateLimitIp = `203.0.113.${(stamp % 200) + 20}`;
    for (let i = 0; i < 4; i += 1) {
      const invalid = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/mfa/challenge',
        remoteAddress: rateLimitIp,
        headers: { cookie: rateLimitedCookie },
        payload: { code: '000000' },
      });
      expect(invalid.statusCode).toBe(401);
    }
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/challenge',
      remoteAddress: rateLimitIp,
      headers: { cookie: rateLimitedCookie },
      payload: { code: '000000' },
    });
    expect(blocked.statusCode).toBe(429);
    const failedAudit = await sys.auditLog.findFirstOrThrow({
      where: { organizationId: orgId, action: 'auth.mfa_failed', actorUserId: userId },
      orderBy: { createdAt: 'desc' },
    });
    expect(failedAudit.payload).toMatchObject({ reason: 'rate_limit' });

    const disable = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/disable',
      headers: { cookie: authCookie, 'x-csrf-token': csrf },
      payload: { code: totp(body.secret_base32) },
    });
    expect(disable.statusCode).toBe(409);
    expect(disable.json<{ error: { code: string } }>().error.code).toBe('MFA_REQUIRED_FOR_ROLE');
  });
});
