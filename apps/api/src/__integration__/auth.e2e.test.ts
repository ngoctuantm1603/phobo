import { randomBytes, scryptSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('auth-e2e-setup'));
let app: Awaited<ReturnType<typeof createApp>>;
let orgA = '';
let orgB = '';
let userId = '';
let membershipA = '';
let rateLimitIp = '';
const email = `auth-${Date.now()}@test.local`;
const password = 'Auth-01-Test-Password!';

beforeAll(async () => {
  app = await createApp();
  await app.init();
  const stamp = Date.now();
  rateLimitIp = `203.0.113.${(stamp % 200) + 20}`;
  const a = await sys.organization.create({ data: { name: 'Auth A', slug: `auth-a-${stamp}` } });
  const b = await sys.organization.create({ data: { name: 'Auth B', slug: `auth-b-${stamp}` } });
  orgA = a.id;
  orgB = b.id;
  const user = await sys.user.create({
    data: { email, passwordHash: await hashPassword(password), displayName: 'Auth Test' },
  });
  userId = user.id;
  const ma = await sys.membership.create({
    data: { organizationId: orgA, userId, role: 'owner', acceptedAt: new Date() },
  });
  membershipA = ma.id;
  await sys.membership.create({
    data: { organizationId: orgB, userId, role: 'admin', acceptedAt: new Date() },
  });
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers([userId]);
  await disconnectPrisma();
});

describe('AUTH-01 e2e', () => {
  it('login -> me -> CSRF -> logout', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password },
    });
    expect(login.statusCode).toBe(200);
    const body = login.json<{ csrfToken: string; organization: { id: string } }>();
    expect(body.organization.id).toBe(orgA);
    const cookies = cookieHeader(login.headers['set-cookie']);
    expect(cookies).toContain('phobo_sid=');
    expect(cookies).toContain('phobo_csrf=');

    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookies } });
    expect(me.statusCode).toBe(200);
    expect(me.json<{ organization: { id: string } }>().organization.id).toBe(orgA);

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: cookies },
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json<{ error: { details: { reason: string } } }>().error.details.reason).toBe('CSRF');

    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: cookies, 'x-csrf-token': body.csrfToken },
    });
    expect(logout.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookies } });
    expect(after.statusCode).toBe(401);
  });

  it('email sai và password sai cùng envelope; lần thứ 5 bị rate limit', async () => {
    const badEmail = `missing-${Date.now()}@test.local`;
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: rateLimitIp,
      payload: { email: badEmail, password: 'wrong' },
    });
    expect(first.statusCode).toBe(401);
    const badPass = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: rateLimitIp,
      payload: { email, password: 'wrong' },
    });
    expect(badPass.statusCode).toBe(401);
    expect(badPass.json().error.message).toBe(first.json().error.message);

    for (let i = 0; i < 3; i++) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: rateLimitIp,
        payload: { email: badEmail, password: 'wrong' },
      });
    }
    const fifth = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: rateLimitIp,
      payload: { email: badEmail, password: 'wrong' },
    });
    expect(fifth.statusCode).toBe(429);
  });

  it('switch-org đổi tenant và rotate session', async () => {
    const { cookies, csrf } = await loginAs(email, password);
    const switched = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-org',
      headers: { cookie: cookies, 'x-csrf-token': csrf },
      payload: { organizationId: orgB },
    });
    expect(switched.statusCode).toBe(200);
    const nextCookies = cookieHeader(switched.headers['set-cookie']);
    const nextCsrf = switched.json<{ csrfToken: string }>().csrfToken;
    expect(nextCsrf).toBeTruthy();
    const oldMe = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookies } });
    expect(oldMe.statusCode).toBe(401);
    const newMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: nextCookies },
    });
    expect(newMe.json<{ organization: { id: string } }>().organization.id).toBe(orgB);
  });

  it('switch-org sang organization không có membership trả 403', async () => {
    const orphanOrg = await sys.organization.create({
      data: { name: 'Auth No Membership', slug: `auth-no-membership-${Date.now()}` },
    });
    try {
      const { cookies, csrf } = await loginAs(email, password);
      const denied = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/switch-org',
        headers: { cookie: cookies, 'x-csrf-token': csrf },
        payload: { organizationId: orphanOrg.id },
      });
      expect(denied.statusCode).toBe(403);
    } finally {
      await sys.organization.delete({ where: { id: orphanOrg.id } });
    }
  });

  it('revoke session làm cookie đó 401', async () => {
    const { cookies, csrf } = await loginAs(email, password);
    const sessions = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/sessions',
      headers: { cookie: cookies },
    });
    const rows = sessions.json<Array<{ id: string }>>();
    const target = rows[0];
    expect(target).toBeTruthy();
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${target!.id}`,
      headers: { cookie: cookies, 'x-csrf-token': csrf },
    });
    expect(revoked.statusCode).toBe(200);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookies } });
    expect(me.statusCode).toBe(401);
  });

  it('đổi mật khẩu giữ session hiện tại, thu hồi session khác và ghi audit', async () => {
    const sessionA = await loginAs(email, password);
    const sessionB = await loginAs(email, password);
    const nextPassword = 'Auth-01-Changed-Password!';
    try {
      const changed = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password/change',
        headers: { cookie: sessionA.cookies, 'x-csrf-token': sessionA.csrf },
        payload: { currentPassword: password, nextPassword },
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.json<{ password_changed: boolean; revoked_sessions: number }>()).toMatchObject({
        password_changed: true,
        revoked_sessions: expect.any(Number),
      });

      const current = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: sessionA.cookies },
      });
      expect(current.statusCode).toBe(200);
      const other = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: sessionB.cookies },
      });
      expect(other.statusCode).toBe(401);

      const audit = await sys.auditLog.findFirst({
        where: {
          organizationId: orgA,
          actorUserId: userId,
          action: 'auth.sessions_revoked_on_credential_change',
          targetId: userId,
        },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit?.payload).toMatchObject({ reason: 'password_changed' });
    } finally {
      await sys.user.update({
        where: { id: userId },
        data: { passwordHash: await hashPassword(password) },
      });
    }
  });

  it('121st write bị 429 + Retry-After, GET cùng session vẫn 200', async () => {
    const auth = await loginAs(email, password);
    for (let i = 0; i < 120; i += 1) {
      const write = await app.inject({
        method: 'PATCH',
        url: '/api/v1/org',
        headers: { cookie: auth.cookies, 'x-csrf-token': auth.csrf },
        payload: { name: `Auth A ${i % 2}` },
      });
      expect(write.statusCode, `write ${i + 1}`).toBe(200);
    }
    const blocked = await app.inject({
      method: 'PATCH',
      url: '/api/v1/org',
      headers: { cookie: auth.cookies, 'x-csrf-token': auth.csrf },
      payload: { name: 'Auth A blocked' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('RATE_LIMITED');

    const read = await app.inject({
      method: 'GET',
      url: '/api/v1/org',
      headers: { cookie: auth.cookies },
    });
    expect(read.statusCode).toBe(200);
  }, 60_000);

  it('viewer DELETE session của user khác trả 403', async () => {
    const viewer = await sys.user.create({
      data: {
        email: `auth-viewer-${Date.now()}@test.local`,
        passwordHash: await hashPassword(password),
        displayName: 'Auth Viewer',
      },
    });
    await sys.membership.create({
      data: { organizationId: orgA, userId: viewer.id, role: 'viewer', acceptedAt: new Date() },
    });
    try {
      const ownerAuth = await loginAs(email, password);
      const ownerSessions = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/sessions',
        headers: { cookie: ownerAuth.cookies },
      });
      const target = ownerSessions.json<Array<{ id: string }>>()[0];
      expect(target).toBeTruthy();

      const viewerAuth = await loginAs(viewer.email, password);
      const denied = await app.inject({
        method: 'DELETE',
        url: `/api/v1/auth/sessions/${target!.id}`,
        headers: { cookie: viewerAuth.cookies, 'x-csrf-token': viewerAuth.csrf },
      });
      expect(denied.statusCode).toBe(403);
    } finally {
      await sys.user.delete({ where: { id: viewer.id } });
    }
  });

  it('membership disabled bị từ chối ngay request kế tiếp', async () => {
    const { cookies } = await loginAs(email, password);
    await sys.membership.update({ where: { id: membershipA }, data: { disabledAt: new Date() } });
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookies } });
    expect(me.statusCode).toBe(401);
    await sys.membership.update({ where: { id: membershipA }, data: { disabledAt: null } });
  });

  it('legacy scrypt login được và rehash thành argon2id', async () => {
    const legacyEmail = `legacy-${Date.now()}@test.local`;
    const legacyPass = 'legacy-password';
    const salt = randomBytes(16).toString('hex');
    const legacy = `scrypt$${salt}$${scryptSync(legacyPass, salt, 32).toString('hex')}`;
    const u = await sys.user.create({
      data: { email: legacyEmail, passwordHash: legacy, displayName: 'Legacy' },
    });
    await sys.membership.create({
      data: { organizationId: orgA, userId: u.id, role: 'viewer', acceptedAt: new Date() },
    });
    try {
      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: legacyEmail, password: legacyPass },
      });
      expect(login.statusCode).toBe(200);
      const refreshed = await sys.user.findUniqueOrThrow({ where: { id: u.id } });
      expect(refreshed.passwordHash).toMatch(/^\$argon2id\$/);
    } finally {
      await sys.user.delete({ where: { id: u.id } });
    }
  });
});

async function loginAs(loginEmail: string, loginPassword: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: loginEmail, password: loginPassword },
  });
  expect(response.statusCode).toBe(200);
  return {
    cookies: cookieHeader(response.headers['set-cookie']),
    csrf: response.json<{ csrfToken: string }>().csrfToken,
  };
}

function cookieHeader(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((v) => v.split(';', 1)[0]).join('; ');
}
