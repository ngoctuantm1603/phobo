import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma, withTenantTx } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext, tenantContext } from '@phobo/shared';
import { createApp } from '../app.js';
import { AuditService } from '../audit/audit.service.js';

const sys = createSystemClient(systemContext('audit-e2e-setup'));
const stamp = Date.now();
const password = 'Audit-01-Test-Password!';
let app: Awaited<ReturnType<typeof createApp>>;
let audit: AuditService;
let orgA = '';
let orgB = '';
let ownerA = '';
let adminA = '';
let viewerA = '';
let ownerB = '';
const users: string[] = [];
const emails = {
  ownerA: 'audit-owner-a-' + stamp + '@test.local',
  adminA: 'audit-admin-a-' + stamp + '@test.local',
  viewerA: 'audit-viewer-a-' + stamp + '@test.local',
  ownerB: 'audit-owner-b-' + stamp + '@test.local',
};

beforeAll(async () => {
  app = await createApp();
  await app.init();
  audit = app.get(AuditService);
  const a = await sys.organization.create({ data: { name: 'Audit A', slug: 'audit-a-' + stamp } });
  const b = await sys.organization.create({ data: { name: 'Audit B', slug: 'audit-b-' + stamp } });
  orgA = a.id;
  orgB = b.id;
  for (const [key, email] of Object.entries(emails) as Array<[keyof typeof emails, string]>) {
    const user = await sys.user.create({
      data: { email, passwordHash: await hashPassword(password), displayName: key },
    });
    users.push(user.id);
    const organizationId = key === 'ownerB' ? orgB : orgA;
    const role = key === 'viewerA' ? 'viewer' : key === 'adminA' ? 'admin' : 'owner';
    await sys.membership.create({
      data: { organizationId, userId: user.id, role, acceptedAt: new Date() },
    });
    if (key === 'ownerA') ownerA = user.id;
    if (key === 'adminA') adminA = user.id;
    if (key === 'viewerA') viewerA = user.id;
    if (key === 'ownerB') ownerB = user.id;
  }
  await sys.membership.create({
    data: { organizationId: orgB, userId: ownerA, role: 'viewer', acceptedAt: new Date() },
  });

  await audit.record(tenantContext(orgA, ownerA, 'seed-1'), 'brand.create', {
    targetId: 'brand-a',
    payload: { slug: 'brand-a', password: 'drop-me' },
  });
  await audit.record(tenantContext(orgA, viewerA, 'seed-2'), 'member.disable', {
    actorUserId: viewerA,
    targetId: 'membership-a',
    payload: { membershipId: 'membership-a' },
  });
  await audit.record(tenantContext(orgA, adminA, 'seed-3'), 'brand.create', {
    targetId: 'brand-a-2',
    payload: { slug: 'brand-a-2' },
  });
  await audit.record(tenantContext(orgB, ownerB, 'seed-b'), 'brand.create', {
    targetId: 'brand-b',
    payload: { slug: 'brand-b' },
  });
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers(users);
  await disconnectPrisma();
});

describe('GET /api/v1/audit', () => {
  it('action/actor/target filters độc lập phân biệt row cạnh tranh', async () => {
    const auth = await login(emails.ownerA, 'audit-a-' + stamp);
    const byAction = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?action=brand.create',
      headers: { cookie: auth.cookies },
    });
    expect(byAction.statusCode).toBe(200);
    expect(byAction.json<{ data: unknown[] }>().data).toHaveLength(2);

    const byActor = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?actor_user_id=' + adminA,
      headers: { cookie: auth.cookies },
    });
    expect(byActor.json<{ data: unknown[] }>().data).toHaveLength(1);

    const byTarget = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?target_type=brand&target_id=brand-a',
      headers: { cookie: auth.cookies },
    });
    expect(byTarget.json<{ data: unknown[] }>().data).toHaveLength(1);
  });

  it('owner lọc action/actor/target và actor DTO không lộ secrets', async () => {
    const auth = await login(emails.ownerA, 'audit-a-' + stamp);
    const response = await app.inject({
      method: 'GET',
      url:
        '/api/v1/audit?action=member.disable&actor_user_id=' +
        viewerA +
        '&target_type=membership&target_id=membership-a',
      headers: { cookie: auth.cookies },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      data: Array<{ action: string; actor: Record<string, unknown>; payload: unknown }>;
    }>();
    expect(body.data).toHaveLength(1);
    expect(body.data[0]?.action).toBe('member.disable');
    expect(body.data[0]?.actor).toEqual({ email: emails.viewerA, displayName: 'viewerA' });
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    expect(JSON.stringify(body)).not.toContain('mfaSecretEnc');
  });

  it('pagination/time filters đúng và tenant B không thấy audit A', async () => {
    const authA = await login(emails.ownerA, 'audit-a-' + stamp);
    const page = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?limit=1',
      headers: { cookie: authA.cookies },
    });
    expect(page.statusCode).toBe(200);
    const first = page.json<{ data: Array<{ id: string }>; next_cursor: string | null }>();
    expect(first.data).toHaveLength(1);
    expect(first.next_cursor).toBeTruthy();
    const next = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?limit=1&cursor=' + first.next_cursor,
      headers: { cookie: authA.cookies },
    });
    const second = next.json<{ data: Array<{ id: string }> }>();
    expect(second.data).toHaveLength(1);
    expect(second.data[0]?.id).not.toBe(first.data[0]?.id);

    const future = encodeURIComponent(new Date(Date.now() + 60_000).toISOString());
    const none = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?from=' + future,
      headers: { cookie: authA.cookies },
    });
    expect(none.json<{ data: unknown[] }>().data).toHaveLength(0);

    const authB = await login(emails.ownerB, 'audit-b-' + stamp);
    const cross = await app.inject({
      method: 'GET',
      url: '/api/v1/audit?action=member.disable',
      headers: { cookie: authB.cookies },
    });
    expect(cross.json<{ data: unknown[] }>().data).toHaveLength(0);
  });

  it('viewer 403; malformed query và from>to đều 400', async () => {
    const viewer = await login(emails.viewerA, 'audit-a-' + stamp);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/audit', headers: { cookie: viewer.cookies } }))
        .statusCode,
    ).toBe(403);

    const owner = await login(emails.ownerA, 'audit-a-' + stamp);
    for (const suffix of [
      '?limit=201',
      '?cursor=bad',
      '?from=bad-date',
      '?from=2026-11-06T00:00:00.000Z&to=2026-11-05T00:00:00.000Z',
    ]) {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/audit' + suffix,
        headers: { cookie: owner.cookies },
      });
      expect(response.statusCode, suffix).toBe(400);
    }
  });

  it('admin được audit.view', async () => {
    const admin = await login(emails.adminA, 'audit-a-' + stamp);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/audit',
      headers: { cookie: admin.cookies },
    });
    expect(response.statusCode).toBe(200);
  });

  it('auth.login_failed fan-out mọi org active trong một lần login sai', async () => {
    const before = await sys.auditLog.count({
      where: { action: 'auth.login_failed', actorUserId: ownerA },
    });
    const failed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      // Unique per integration run so Redis login-failure counters cannot leak across reruns.
      remoteAddress: `198.51.100.${(stamp % 254) + 1}`,
      payload: { email: emails.ownerA, password: 'wrong-once' },
    });
    expect(failed.statusCode).toBe(401);
    const rows = await sys.auditLog.findMany({
      where: { action: 'auth.login_failed', actorUserId: ownerA },
      orderBy: { createdAt: 'desc' },
    });
    expect(rows).toHaveLength(before + 2);
    expect(new Set(rows.slice(0, 2).map((row) => row.organizationId))).toEqual(new Set([orgA, orgB]));
    expect(rows[0]?.payload).toMatchObject({ reason: 'invalid_password' });
    expect(rows[1]?.payload).toMatchObject({ reason: 'invalid_password' });
  });

  it('record trong withTenantTx rollback khi transaction lỗi', async () => {
    const targetId = 'rollback-' + Date.now();
    const ctx = tenantContext(orgA, ownerA, 'rollback-rid');
    await expect(
      withTenantTx(ctx, async (tx) => {
        await audit.record(ctx, 'brand.delete', { targetId }, undefined, tx);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(
      await sys.auditLog.count({ where: { organizationId: orgA, action: 'brand.delete', targetId } }),
    ).toBe(0);
  });
});

async function login(email: string, organizationSlug: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password, organizationSlug },
  });
  expect(response.statusCode).toBe(200);
  return { cookies: cookieHeader(response.headers['set-cookie']) };
}

function cookieHeader(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((value) => value.split(';', 1)[0]).join('; ');
}
