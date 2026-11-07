import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('ops-e2e-setup'));
const stamp = Date.now();
const password = 'OPS-01-Test-Password!';
const orgSlug = `ops-a-${stamp}`;
const outboxFixtureNow = new Date(Date.now() + 365 * 24 * 60 * 60_000);
const emails = {
  owner: `ops-owner-${stamp}@test.local`,
  admin: `ops-admin-${stamp}@test.local`,
  viewer: `ops-viewer-${stamp}@test.local`,
};
let app: Awaited<ReturnType<typeof createApp>>;
let organizationId = '';
const userIds: string[] = [];

beforeAll(async () => {
  app = await createApp();
  await app.init();
  const organization = await sys.organization.create({ data: { name: 'OPS A', slug: orgSlug } });
  organizationId = organization.id;
  for (const [role, email] of Object.entries(emails) as Array<[keyof typeof emails, string]>) {
    const user = await sys.user.create({
      data: { email, passwordHash: await hashPassword(password), displayName: `OPS ${role}` },
    });
    userIds.push(user.id);
    await sys.membership.create({
      data: { organizationId, userId: user.id, role, acceptedAt: new Date() },
    });
  }
  await sys.featureFlag.deleteMany({ where: { key: 'native_scheduling', organizationId: null } });
  await sys.jobOutbox.create({
    data: {
      organizationId,
      kind: 'publish',
      aggregateId: `ops-pending-${stamp}`,
      generation: 1,
      payload: { secret: 'must-not-leak' },
      availableAt: new Date(outboxFixtureNow.getTime() - 11 * 60_000),
      lastError: 'x'.repeat(400),
    },
  });
  await sys.jobOutbox.create({
    data: {
      organizationId,
      kind: 'reconcile',
      aggregateId: `ops-stale-${stamp}`,
      generation: 1,
      payload: { secret: 'must-not-leak-stale' },
      availableAt: new Date(outboxFixtureNow.getTime() - 20 * 60_000),
      dispatchedAt: new Date(outboxFixtureNow.getTime() - 10 * 60_000),
    },
  });
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
  await sys.featureFlag.deleteMany({ where: { key: 'native_scheduling', organizationId: null } });
  await app.close();
  await deleteTestOrgs([organizationId]);
  await deleteTestUsers(userIds);
  await disconnectPrisma();
});

describe('OPS-01 admin endpoints', () => {
  it('health giữ @Authenticated: viewer 200 và outbox cũ làm degraded', async () => {
    useOutboxFixtureClock();
    const viewer = await login(emails.viewer);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/health',
      headers: { cookie: viewer.cookies },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      status: string;
      db: { ok: boolean; latencyMs: number };
      worker: { missing: boolean; instances: unknown[] };
      outbox: { pending: number; oldestPendingAgeSec: number | null; claimedStale: number };
      disk: { mediaPath: string; freeBytes: number; freePct: number };
    }>();
    expect(body.db.ok).toBe(true);
    expect(body.outbox.pending).toBeGreaterThanOrEqual(1);
    expect(body.outbox.oldestPendingAgeSec).toBeGreaterThanOrEqual(600);
    expect(body.outbox.claimedStale).toBeGreaterThanOrEqual(1);
    expect(body.status).toBe('degraded');
    expect(body.disk).toEqual(
      expect.objectContaining({
        mediaPath: expect.any(String),
        freeBytes: expect.any(Number),
        freePct: expect.any(Number),
      }),
    );
  });

  it('outbox chỉ Owner/Admin, lọc pending/stale và không lộ payload', async () => {
    useOutboxFixtureClock();
    const viewer = await login(emails.viewer);
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/outbox?status=pending',
      headers: { cookie: viewer.cookies },
    });
    expect(denied.statusCode).toBe(403);

    const admin = await login(emails.admin);
    const pending = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/outbox?status=pending&limit=10',
      headers: { cookie: admin.cookies },
    });
    expect(pending.statusCode).toBe(200);
    const pendingText = pending.body;
    expect(pendingText).toContain(`ops-pending-${stamp}`);
    expect(pendingText).not.toContain('must-not-leak');
    const pendingRows = pending.json<{ data: Array<{ lastError: string | null }> }>().data;
    expect(pendingRows.find((row) => row.lastError)?.lastError).toBe('<b64***>');

    const stale = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/outbox?status=stale&limit=10',
      headers: { cookie: admin.cookies },
    });
    expect(stale.statusCode).toBe(200);
    expect(stale.body).toContain(`ops-stale-${stamp}`);
    expect(stale.body).not.toContain('must-not-leak-stale');
  });

  it('queues chỉ Owner/Admin và trả đủ queue + outbox counters', async () => {
    useOutboxFixtureClock();
    const viewer = await login(emails.viewer);
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/queues',
      headers: { cookie: viewer.cookies },
    });
    expect(denied.statusCode).toBe(403);

    const admin = await login(emails.admin);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/queues',
      headers: { cookie: admin.cookies },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      data: Array<{ name: string }>;
      outbox: { pending: number; stale: number };
    }>();
    expect(body.data.map((row) => row.name)).toEqual([
      'publish',
      'reconcile',
      'insights_sync',
      'media_process',
      'notify',
      'maintenance',
    ]);
    expect(body.outbox.pending).toBeGreaterThanOrEqual(1);
    expect(body.outbox.stale).toBeGreaterThanOrEqual(1);
  });

  it('flags: defaults registry, Admin không set global, Owner set global + audit', async () => {
    const viewer = await login(emails.viewer);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/admin/flags',
          headers: { cookie: viewer.cookies },
        })
      ).statusCode,
    ).toBe(403);

    const admin = await login(emails.admin);
    const flags = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/flags',
      headers: { cookie: admin.cookies },
    });
    expect(flags.statusCode).toBe(200);
    const defaults = flags.json<{ data: Array<{ key: string; enabled: boolean; scope: string }> }>().data;
    expect(defaults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'native_scheduling', enabled: false, scope: 'default' }),
        expect.objectContaining({ key: 'insights_sync', enabled: true, scope: 'default' }),
        expect.objectContaining({ key: 'publishing_enabled', enabled: true, scope: 'default' }),
      ]),
    );
    const adminGlobal = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/flags',
      headers: {
        cookie: admin.cookies,
        'content-type': 'application/json',
        'x-csrf-token': admin.csrfToken,
      },
      payload: { key: 'native_scheduling', enabled: true, scope: 'global', payload: { source: 'test' } },
    });
    expect(adminGlobal.statusCode).toBe(403);

    const owner = await login(emails.owner);
    const ownerGlobal = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/flags',
      headers: {
        cookie: owner.cookies,
        'content-type': 'application/json',
        'x-csrf-token': owner.csrfToken,
      },
      payload: { key: 'native_scheduling', enabled: true, scope: 'global', payload: { source: 'test' } },
    });
    expect(ownerGlobal.statusCode).toBe(200);
    expect(ownerGlobal.json()).toMatchObject({ key: 'native_scheduling', enabled: true, scope: 'global' });

    const audit = await sys.auditLog.findFirst({
      where: { organizationId, action: 'flag.update', targetId: 'native_scheduling' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit?.payload).toMatchObject({
      key: 'native_scheduling',
      scope: 'global',
      from: { enabled: false },
      to: { enabled: true },
    });
  });

  it('Admin được cập nhật organization flag', async () => {
    const admin = await login(emails.admin);
    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/flags',
      headers: {
        cookie: admin.cookies,
        'content-type': 'application/json',
        'x-csrf-token': admin.csrfToken,
      },
      payload: { key: 'insights_sync', enabled: false, scope: 'organization' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ key: 'insights_sync', enabled: false, scope: 'organization' });
  });
});

async function login(email: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password, organizationSlug: orgSlug },
  });
  expect(response.statusCode).toBe(200);
  const body = response.json<{ csrfToken: string }>();
  return { cookies: cookieHeader(response.headers['set-cookie']), csrfToken: body.csrfToken };
}

function cookieHeader(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((value) => value.split(';', 1)[0]).join('; ');
}

function useOutboxFixtureClock() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(outboxFixtureNow);
}
