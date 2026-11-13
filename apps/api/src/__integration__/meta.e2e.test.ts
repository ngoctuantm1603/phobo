import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { FakeMetaAdapter } from '@phobo/meta-adapter/testing';
import { systemContext } from '@phobo/shared';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AppModule } from '../app.module.js';
import { HttpExceptionFilter } from '../common/http-exception.filter.js';
import { META_ADAPTER } from '../meta/meta.tokens.js';

const sys = createSystemClient(systemContext('meta-e2e-setup'));
const stamp = Date.now();
const password = 'META-01-Strong-Password!';
const emailA = 'meta-admin-a-' + stamp + '@test.local';
const emailB = 'meta-admin-b-' + stamp + '@test.local';
let app: NestFastifyApplication;
let fake: FakeMetaAdapter;
let orgA = '';
let orgB = '';
let userA = '';
let userB = '';
let connectionId = '';

beforeAll(async () => {
  fake = new FakeMetaAdapter();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(META_ADAPTER)
    .useValue(fake)
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.register(cookie);
  await app.register(multipart, { limits: { files: 1, fileSize: 1024 * 1024 * 1024 } });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
  fake.addPage({
    id: 'provider-page-1-' + stamp,
    name: 'Meta Page 1',
    category: 'Business',
    tasks: ['CREATE_CONTENT', 'MODERATE', 'ANALYZE'],
  });
  fake.addPage({
    id: 'provider-page-2-' + stamp,
    name: 'Meta Page 2',
    category: 'Retail',
    tasks: ['CREATE_CONTENT', 'ANALYZE'],
  });
  fake.addPage({
    id: 'provider-page-3-' + stamp,
    name: 'Meta Page 3',
    category: 'Other',
    tasks: ['MODERATE'],
  });
  for (let index = 4; index <= 6; index++) {
    fake.addPage({
      id: 'provider-page-' + index + '-' + stamp,
      name: 'Meta Page ' + index,
      tasks: index % 2 === 0 ? ['ANALYZE'] : ['CREATE_CONTENT', 'MODERATE'],
    });
  }

  const [a, b] = await Promise.all([
    sys.organization.create({ data: { name: 'Meta A', slug: 'meta-a-' + stamp } }),
    sys.organization.create({ data: { name: 'Meta B', slug: 'meta-b-' + stamp } }),
  ]);
  orgA = a.id;
  orgB = b.id;
  const [adminA, adminB] = await Promise.all([
    sys.user.create({
      data: { email: emailA, passwordHash: await hashPassword(password), displayName: 'Meta Admin A' },
    }),
    sys.user.create({
      data: { email: emailB, passwordHash: await hashPassword(password), displayName: 'Meta Admin B' },
    }),
  ]);
  userA = adminA.id;
  userB = adminB.id;
  await sys.membership.createMany({
    data: [
      { organizationId: orgA, userId: userA, role: 'admin', acceptedAt: new Date() },
      { organizationId: orgB, userId: userB, role: 'admin', acceptedAt: new Date() },
    ],
  });
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers([userA, userB]);
  await disconnectPrisma();
});

describe('META-01 OAuth/connect/pages e2e', () => {
  it('state one-time → connection encrypted + audit + redirect', async () => {
    const auth = await login(emailA, 'meta-a-' + stamp);
    const start = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connect/start',
      headers: { cookie: auth.cookies },
    });
    expect(start.statusCode).toBe(200);
    const startBody = start.json<{ url: string }>();
    const oauth = new URL(startBody.url);
    const state = oauth.searchParams.get('state');
    expect(state).toBeTruthy();
    expect(oauth.searchParams.get('scope')).toContain('pages_show_list');
    expect(cookieHeader(start.headers['set-cookie'])).toContain('phobo_oauth_state=');

    const bad = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connect/callback?code=fake-code&state=wrong-state-value-1234567890',
      headers: { cookie: 'phobo_oauth_state=' + state },
    });
    expect(bad.statusCode).toBe(302);
    expect(bad.headers.location).toContain('/meta/connections?error=VALIDATION');

    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connect/callback?error=access_denied&state=' + encodeURIComponent(state ?? ''),
      headers: { cookie: 'phobo_oauth_state=' + state },
    });
    expect(denied.statusCode).toBe(302);
    expect(denied.headers.location).toContain('/meta/connections?error=access_denied');

    const callback = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connect/callback?code=fake-code&state=' + encodeURIComponent(state ?? ''),
      headers: { cookie: 'phobo_oauth_state=' + state },
    });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toContain('/meta/connections?connected=');
    connectionId = new URL(callback.headers.location!, 'http://local.test').searchParams.get('connected')!;

    const connection = await sys.metaConnection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(connection).toMatchObject({
      organizationId: orgA,
      providerUserId: 'fake-provider-user',
      status: 'active',
    });
    expect(connection.userTokenEnc).toMatch(/^enc:v1:/);
    expect(connection.tokenExpiresAt).not.toBeNull();
    expect(
      await sys.auditLog.count({
        where: { organizationId: orgA, action: 'meta.connect', targetId: connectionId },
      }),
    ).toBe(1);

    const replay = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connect/callback?code=fake-code&state=' + encodeURIComponent(state ?? ''),
      headers: { cookie: 'phobo_oauth_state=' + state },
    });
    expect(replay.statusCode).toBe(302);
    expect(replay.headers.location).toContain('/meta/connections?error=VALIDATION');
  });

  it('available-pages cache 3 phút, không lộ token, cross-tenant 404', async () => {
    const authA = await login(emailA, 'meta-a-' + stamp);
    const before = fake.callCount('listManagedPages');
    const first = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connections/' + connectionId + '/available-pages',
      headers: { cookie: authA.cookies },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json<{ data: unknown[] }>().data).toHaveLength(6);
    expect(JSON.stringify(first.json())).not.toContain('fake-page-token');

    const second = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connections/' + connectionId + '/available-pages',
      headers: { cookie: authA.cookies },
    });
    expect(second.statusCode).toBe(200);
    expect(fake.callCount('listManagedPages') - before).toBe(1);

    const authB = await login(emailB, 'meta-b-' + stamp);
    const cross = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connections/' + connectionId + '/available-pages',
      headers: { cookie: authB.cookies },
    });
    expect(cross.statusCode).toBe(404);
  });

  it('import 6 pages từ tasks, không gọi checkCapabilities/Page token, re-import giữ brand_id', async () => {
    const auth = await login(emailA, 'meta-a-' + stamp);
    const page1 = 'provider-page-1-' + stamp;
    const page2 = 'provider-page-2-' + stamp;
    const selectedIds = Array.from({ length: 6 }, (_, index) => 'provider-page-' + (index + 1) + '-' + stamp);
    const capabilityCallsBefore = fake.callCount('checkCapabilities');
    const imported = await app.inject({
      method: 'POST',
      url: '/api/v1/meta/connections/' + connectionId + '/import-pages',
      headers: authHeaders(auth),
      payload: { page_ids: selectedIds },
    });
    expect(imported.statusCode).toBe(201);
    expect(fake.callCount('checkCapabilities')).toBe(capabilityCallsBefore);
    const rows = await sys.facebookPage.findMany({
      where: { organizationId: orgA, metaConnectionId: connectionId },
      orderBy: { providerPageId: 'asc' },
    });
    expect(rows).toHaveLength(6);
    expect(rows[0]?.capabilities).toMatchObject({
      canPublish: true,
      canManageEngagement: true,
      canReadInsights: true,
    });
    expect(rows[2]?.capabilities).toMatchObject({
      canPublish: false,
      canManageEngagement: true,
      canReadInsights: false,
    });
    expect(rows.every((row) => row.pageTokenEnc.startsWith('enc:v1:'))).toBe(true);
    expect(rows.every((row) => Array.isArray(row.tasks) && row.tasks.length > 0)).toBe(true);
    expect(rows.every((row) => row.capabilityCheckedAt !== null)).toBe(true);

    const brand = await sys.brand.create({
      data: { organizationId: orgA, name: 'Keep Brand', slug: 'keep-brand-' + stamp },
    });
    await sys.facebookPage.update({ where: { id: rows[0]!.id }, data: { brandId: brand.id } });

    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/meta/connections/' + connectionId + '/import-pages',
      headers: authHeaders(auth),
      payload: { page_ids: [page1, page2] },
    });
    expect(again.statusCode).toBe(201);
    expect(
      await sys.facebookPage.count({
        where: { organizationId: orgA, metaConnectionId: connectionId },
      }),
    ).toBe(6);
    expect(await sys.facebookPage.findUniqueOrThrow({ where: { id: rows[0]!.id } })).toMatchObject({
      brandId: brand.id,
      status: 'active',
    });

    const revoke = await app.inject({
      method: 'DELETE',
      url: '/api/v1/meta/connections/' + connectionId,
      headers: authHeaders(auth),
    });
    expect(revoke.statusCode).toBe(200);
    expect(await sys.metaConnection.findUniqueOrThrow({ where: { id: connectionId } })).toMatchObject({
      status: 'revoked',
      userTokenEnc: '',
    });
    const after = await sys.facebookPage.findMany({
      where: { organizationId: orgA, metaConnectionId: connectionId },
    });
    expect(after).toHaveLength(6);
    expect(after.every((page) => page.status === 'disconnected')).toBe(true);
  });

  it('import cap 20 page/request trả 422 trước khi gọi Meta', async () => {
    const auth = await login(emailA, 'meta-a-' + stamp);
    const before = fake.callCount('listManagedPages');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/meta/connections/' + connectionId + '/import-pages',
      headers: authHeaders(auth),
      payload: { page_ids: Array.from({ length: 21 }, (_, index) => `provider-over-cap-${index}`) },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json<{ error: { code: string } }>().error.code).toBe('VALIDATION');
    expect(fake.callCount('listManagedPages')).toBe(before);
  });

  it('reconnect rồi refresh gặp code 190 → needs_reconnect + đúng 1 event', async () => {
    const auth = await login(emailA, 'meta-a-' + stamp);
    const start = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connect/start',
      headers: { cookie: auth.cookies },
    });
    const state = new URL(start.json<{ url: string }>().url).searchParams.get('state')!;
    const callback = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connect/callback?code=reconnect&state=' + encodeURIComponent(state),
      headers: { cookie: 'phobo_oauth_state=' + state },
    });
    expect(callback.statusCode).toBe(302);
    const reconnected = await sys.metaConnection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(reconnected.status).toBe('active');

    const importAgain = await app.inject({
      method: 'POST',
      url: '/api/v1/meta/connections/' + connectionId + '/import-pages',
      headers: authHeaders(auth),
      payload: {
        page_ids: ['provider-page-1-' + stamp, 'provider-page-2-' + stamp],
      },
    });
    expect(importAgain.statusCode).toBe(201);

    fake.failNext('listManagedPages', 'PERMISSION', undefined, 190);
    const refresh = await app.inject({
      method: 'POST',
      url: '/api/v1/meta/connections/' + connectionId + '/refresh-capabilities',
      headers: authHeaders(auth),
    });
    expect(refresh.statusCode).toBe(200);
    expect(refresh.json()).toMatchObject({ needs_reconnect: true });
    expect(await sys.metaConnection.findUniqueOrThrow({ where: { id: connectionId } })).toMatchObject({
      status: 'needs_reconnect',
    });
    expect(
      await sys.domainEvent.count({
        where: {
          organizationId: orgA,
          type: 'connection.needs_reconnect',
          aggregateId: connectionId,
        },
      }),
    ).toBe(1);

    const repeated = await app.inject({
      method: 'POST',
      url: '/api/v1/meta/connections/' + connectionId + '/refresh-capabilities',
      headers: authHeaders(auth),
    });
    expect(repeated.statusCode).toBe(200);
    expect(
      await sys.domainEvent.count({
        where: {
          organizationId: orgA,
          type: 'connection.needs_reconnect',
          aggregateId: connectionId,
        },
      }),
    ).toBe(1);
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
