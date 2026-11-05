import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('notifications-e2e-setup'));
const stamp = Date.now();
const password = 'NOTIF-01-Strong-Password!';
const adminEmail = 'notif-admin-' + stamp + '@test.local';
const viewerEmail = 'notif-viewer-' + stamp + '@test.local';
const otherEmail = 'notif-other-' + stamp + '@test.local';
let app: Awaited<ReturnType<typeof createApp>>;
let orgA = '';
let orgB = '';
const userIds: string[] = [];

beforeAll(async () => {
  app = await createApp();
  await app.init();
  const [a, b] = await Promise.all([
    sys.organization.create({ data: { name: 'Notif A', slug: 'notif-a-' + stamp } }),
    sys.organization.create({ data: { name: 'Notif B', slug: 'notif-b-' + stamp } }),
  ]);
  orgA = a.id;
  orgB = b.id;
  const [admin, viewer, other] = await Promise.all([
    sys.user.create({
      data: { email: adminEmail, passwordHash: await hashPassword(password), displayName: 'Notif Admin' },
    }),
    sys.user.create({
      data: { email: viewerEmail, passwordHash: await hashPassword(password), displayName: 'Notif Viewer' },
    }),
    sys.user.create({
      data: { email: otherEmail, passwordHash: await hashPassword(password), displayName: 'Notif Other' },
    }),
  ]);
  userIds.push(admin.id, viewer.id, other.id);
  await sys.membership.createMany({
    data: [
      { organizationId: orgA, userId: admin.id, role: 'admin', acceptedAt: new Date() },
      { organizationId: orgA, userId: viewer.id, role: 'viewer', acceptedAt: new Date() },
      { organizationId: orgB, userId: other.id, role: 'admin', acceptedAt: new Date() },
    ],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers(userIds);
  await disconnectPrisma();
});

describe('NOTIF-01 notifications API', () => {
  it('PUT mã hóa token, GET chỉ trả chatIdMasked và audit không lộ secret', async () => {
    const auth = await login(adminEmail, 'notif-a-' + stamp);
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/notifications/channels/telegram',
      headers: authHeaders(auth),
      payload: {
        botToken: '123456:VERY_SECRET_TELEGRAM_TOKEN',
        chatId: '-100123456789',
        events: ['worker.heartbeat_missed', 'connection.needs_reconnect'],
        enabled: true,
      },
    });
    expect(put.statusCode).toBe(200);
    const channelId = put.json<{ data: { id: string; chatIdMasked: string } }>().data.id;
    expect(put.json()).toMatchObject({
      data: { id: channelId, chatIdMasked: '***6789', enabled: true },
    });
    expect(JSON.stringify(put.json())).not.toContain('VERY_SECRET');

    const row = await sys.notificationChannel.findUniqueOrThrow({ where: { id: channelId } });
    expect(row.organizationId).toBe(orgA);
    expect(row.configEnc).toMatch(/^enc:v1:/);
    expect(row.configEnc).not.toContain('VERY_SECRET');
    expect(row.chatIdMasked).toBe('***6789');

    const get = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/channels/telegram',
      headers: { cookie: auth.cookies },
    });
    expect(get.statusCode).toBe(200);
    expect(get.json()).toMatchObject({ data: { id: channelId, chatIdMasked: '***6789' } });
    expect(JSON.stringify(get.json())).not.toContain('botToken');

    const audit = await sys.auditLog.findFirstOrThrow({
      where: { organizationId: orgA, action: 'notification.channel.update', targetId: channelId },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit.payload)).not.toContain('VERY_SECRET');
    expect(JSON.stringify(audit.payload)).not.toContain('-100123456789');
  });

  it('PUT không botToken giữ token cũ; test send dùng secret reveal + audit', async () => {
    const auth = await login(adminEmail, 'notif-a-' + stamp);
    const before = await sys.notificationChannel.findFirstOrThrow({ where: { organizationId: orgA } });
    const update = await app.inject({
      method: 'PUT',
      url: '/api/v1/notifications/channels/telegram',
      headers: authHeaders(auth),
      payload: {
        chatId: '-100999988887',
        events: ['worker.heartbeat_missed'],
        enabled: true,
      },
    });
    expect(update.statusCode).toBe(200);
    const after = await sys.notificationChannel.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.configEnc).toMatch(/^enc:v1:/);

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const test = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/channels/telegram/test',
      headers: authHeaders(auth),
    });
    expect(test.statusCode).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/bot123456:VERY_SECRET_TELEGRAM_TOKEN/');
    expect(
      await sys.auditLog.count({
        where: { organizationId: orgA, action: 'notification.test', targetId: before.id },
      }),
    ).toBe(1);
    expect(
      await sys.auditLog.count({
        where: { organizationId: orgA, action: 'secret.reveal', targetId: before.id },
      }),
    ).toBeGreaterThanOrEqual(1);
  });

  it('Telegram test failure returns NOTIFICATION_UNAVAILABLE (502) without leaking token', async () => {
    const auth = await login(adminEmail, 'notif-a-' + stamp);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 503 })),
    );
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/channels/telegram/test',
      headers: authHeaders(auth),
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ error: { code: 'NOTIFICATION_UNAVAILABLE' } });
    expect(response.body).not.toContain('VERY_SECRET_TELEGRAM_TOKEN');
  });

  it('RBAC viewer bị 403, org khác không đọc được channel org A, events lạ bị 400', async () => {
    const viewer = await login(viewerEmail, 'notif-a-' + stamp);
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/channels/telegram',
      headers: { cookie: viewer.cookies },
    });
    expect(denied.statusCode).toBe(403);

    const other = await login(otherEmail, 'notif-b-' + stamp);
    const isolated = await app.inject({
      method: 'GET',
      url: '/api/v1/notifications/channels/telegram',
      headers: { cookie: other.cookies },
    });
    expect(isolated.statusCode).toBe(200);
    expect(isolated.json()).toEqual({ data: null });

    const admin = await login(adminEmail, 'notif-a-' + stamp);
    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/v1/notifications/channels/telegram',
      headers: authHeaders(admin),
      payload: {
        chatId: '-1001',
        events: ['not.allowed'],
        enabled: true,
      },
    });
    expect(invalid.statusCode).toBe(400);
  });
});

async function login(email: string, organizationSlug: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password, organizationSlug },
  });
  expect(response.statusCode).toBe(200);
  return {
    cookies: cookieHeader(response.headers['set-cookie']),
    csrf: response.json<{ csrfToken: string }>().csrfToken,
  };
}

function authHeaders(auth: { cookies: string; csrf: string }) {
  return { cookie: auth.cookies, 'x-csrf-token': auth.csrf };
}

function cookieHeader(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((value) => value.split(';', 1)[0]).join('; ');
}
