import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { FakeMetaAdapter } from '@phobo/meta-adapter/testing';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { systemContext } from '@phobo/shared';
import { AppModule } from '../app.module.js';
import { HttpExceptionFilter } from '../common/http-exception.filter.js';
import { AuditService } from '../audit/audit.service.js';
import { META_ADAPTER } from '../meta/meta.tokens.js';
import { SecretsService } from '../secrets/secrets.service.js';

const sys = createSystemClient(systemContext('pages-e2e-setup'));
const stamp = Date.now();
const password = 'RBAC-01-Test-Password!';
let app: NestFastifyApplication;
let fake: FakeMetaAdapter;
let orgA = '';
let orgB = '';
let page1 = '';
let page2 = '';
let pageB = '';
let providerPage1 = '';
let managerMembership = '';
let viewerMembership = '';
let crossMembership = '';
const users: string[] = [];
const emails = {
  admin: 'rbac-admin-' + stamp + '@test.local',
  manager: 'rbac-manager-' + stamp + '@test.local',
  editor: 'rbac-editor-' + stamp + '@test.local',
  viewer: 'rbac-viewer-' + stamp + '@test.local',
  cross: 'rbac-cross-' + stamp + '@test.local',
};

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
  const a = await sys.organization.create({ data: { name: 'RBAC A', slug: 'rbac-a-' + stamp } });
  const b = await sys.organization.create({ data: { name: 'RBAC B', slug: 'rbac-b-' + stamp } });
  orgA = a.id;
  orgB = b.id;

  for (const [role, email] of Object.entries(emails) as Array<[keyof typeof emails, string]>) {
    const user = await sys.user.create({
      data: { email, passwordHash: await hashPassword(password), displayName: role },
    });
    users.push(user.id);
    const organizationId = role === 'cross' ? orgB : orgA;
    const membership = await sys.membership.create({
      data: {
        organizationId,
        userId: user.id,
        role: role === 'cross' ? 'viewer' : role,
        acceptedAt: new Date(),
      },
    });
    if (role === 'manager') managerMembership = membership.id;
    if (role === 'viewer') viewerMembership = membership.id;
    if (role === 'cross') crossMembership = membership.id;
  }

  const admin = await sys.user.findUniqueOrThrow({ where: { email: emails.admin } });
  const meta = await sys.metaConnection.create({
    data: {
      organizationId: orgA,
      connectedByUserId: admin.id,
      providerUserId: 'e2e-provider',
      providerAppId: 'e2e-app',
      userTokenEnc: 'secret-user-token',
      status: 'active',
    },
  });
  const p1 = await sys.facebookPage.create({
    data: {
      organizationId: orgA,
      metaConnectionId: meta.id,
      providerPageId: 'e2e-page-1-' + stamp,
      name: 'E2E Page 1',
      pageTokenEnc: 'secret-page-token-1',
      status: 'active',
    },
  });
  const p2 = await sys.facebookPage.create({
    data: {
      organizationId: orgA,
      metaConnectionId: meta.id,
      providerPageId: 'e2e-page-2-' + stamp,
      name: 'E2E Page 2',
      pageTokenEnc: 'secret-page-token-2',
      status: 'active',
    },
  });
  page1 = p1.id;
  page2 = p2.id;
  providerPage1 = p1.providerPageId;
  const cross = await sys.user.findUniqueOrThrow({ where: { email: emails.cross } });
  const metaB = await sys.metaConnection.create({
    data: {
      organizationId: orgB,
      connectedByUserId: cross.id,
      providerUserId: 'e2e-provider-b',
      providerAppId: 'e2e-app',
      userTokenEnc: 'secret-user-token-b',
      status: 'active',
    },
  });
  pageB = (
    await sys.facebookPage.create({
      data: {
        organizationId: orgB,
        metaConnectionId: metaB.id,
        providerPageId: 'e2e-page-b-' + stamp,
        name: 'E2E Page B',
        pageTokenEnc: 'secret-page-token-b',
        status: 'active',
      },
    })
  ).id;
  const manager = await sys.membership.findUniqueOrThrow({ where: { id: managerMembership } });
  const viewer = await sys.membership.findUniqueOrThrow({ where: { id: viewerMembership } });
  await sys.pageGrant.createMany({
    data: [
      {
        organizationId: orgA,
        membershipId: managerMembership,
        facebookPageId: page1,
        permissions: ['view', 'approve'],
        grantedBy: manager.userId,
      },
      {
        organizationId: orgA,
        membershipId: viewerMembership,
        facebookPageId: page1,
        permissions: ['view'],
        grantedBy: manager.userId,
      },
    ],
  });
  void viewer;
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers(users);
  await disconnectPrisma();
});

describe('RBAC-01 pages e2e', () => {
  it('viewer chỉ thấy page có view grant và API không serialize token mã hóa', async () => {
    const viewer = await login(emails.viewer);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/pages?limit=1',
      headers: { cookie: viewer.cookies },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{ data: Array<{ id: string }>; next_cursor: string | null }>();
    expect(body.data.map((row) => row.id)).toEqual([page1]);
    expect(body.next_cursor).toBeNull();
    expect(response.body).not.toContain('pageTokenEnc');
    expect(response.body).not.toContain('page_token_enc');
    expect(response.body).not.toContain('userTokenEnc');
    expect(response.body).not.toContain('user_token_enc');
    expect(response.body).not.toContain('secret-page-token');
  });

  it('manager list thấy tất cả nhưng detail vẫn cần view grant theo MATRIX', async () => {
    const manager = await login(emails.manager);
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/pages',
      headers: { cookie: manager.cookies },
    });
    expect(list.statusCode).toBe(200);
    expect(
      list
        .json<{ data: Array<{ id: string }> }>()
        .data.map((row) => row.id)
        .sort(),
    ).toEqual([page1, page2].sort());
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/pages/' + page1,
          headers: { cookie: manager.cookies },
        })
      ).statusCode,
    ).toBe(200);
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/pages/' + page2,
      headers: { cookie: manager.cookies },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.details.action).toBe('page.view');
  });

  it('manager approve P1 cập nhật grant + audit; P2 và editor bị 403', async () => {
    const manager = await login(emails.manager);
    const updated = await app.inject({
      method: 'PUT',
      url: '/api/v1/pages/' + page1 + '/grants',
      headers: authHeaders(manager),
      payload: {
        grants: [
          { membership_id: managerMembership, permissions: ['view', 'approve'] },
          { membership_id: viewerMembership, permissions: ['view', 'analytics'] },
        ],
      },
    });
    expect(updated.statusCode).toBe(200);
    const audit = await sys.auditLog.findFirst({
      where: { organizationId: orgA, action: 'page.grant.update', targetId: page1 },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    const payload = audit!.payload as {
      pageId: string;
      changes: Array<{ membershipId: string; from: string[]; to: string[] }>;
    };
    expect(payload.pageId).toBe(page1);
    expect(payload.changes).toContainEqual({
      membershipId: viewerMembership,
      from: ['view'],
      to: ['analytics', 'view'],
    });

    const deniedP2 = await app.inject({
      method: 'PUT',
      url: '/api/v1/pages/' + page2 + '/grants',
      headers: authHeaders(manager),
      payload: { grants: [] },
    });
    expect(deniedP2.statusCode).toBe(403);

    const editor = await login(emails.editor);
    const deniedEditor = await app.inject({
      method: 'PUT',
      url: '/api/v1/pages/' + page1 + '/grants',
      headers: authHeaders(editor),
      payload: { grants: [] },
    });
    expect(deniedEditor.statusCode).toBe(403);
  });

  it('Admin validation trả 400; membership khác tenant trả 404', async () => {
    const admin = await login(emails.admin);
    const invalidPermission = await app.inject({
      method: 'PUT',
      url: '/api/v1/pages/' + page1 + '/grants',
      headers: authHeaders(admin),
      payload: { grants: [{ membership_id: viewerMembership, permissions: ['root'] }] },
    });
    expect(invalidPermission.statusCode).toBe(400);

    const duplicate = await app.inject({
      method: 'PUT',
      url: '/api/v1/pages/' + page1 + '/grants',
      headers: authHeaders(admin),
      payload: {
        grants: [
          { membership_id: viewerMembership, permissions: ['view'] },
          { membership_id: viewerMembership, permissions: ['analytics'] },
        ],
      },
    });
    expect(duplicate.statusCode).toBe(400);

    const crossTenant = await app.inject({
      method: 'PUT',
      url: '/api/v1/pages/' + page1 + '/grants',
      headers: authHeaders(admin),
      payload: { grants: [{ membership_id: crossMembership, permissions: ['view'] }] },
    });
    expect(crossTenant.statusCode).toBe(404);
  });

  it('audit lỗi thì replace grants rollback cùng transaction', async () => {
    const admin = await login(emails.admin);
    const before = await sys.pageGrant.findMany({
      where: { organizationId: orgA, facebookPageId: page1 },
      orderBy: { membershipId: 'asc' },
      select: { membershipId: true, permissions: true },
    });
    const spy = vi.spyOn(AuditService.prototype, 'record').mockRejectedValueOnce(new Error('audit fail'));
    try {
      const failed = await app.inject({
        method: 'PUT',
        url: '/api/v1/pages/' + page1 + '/grants',
        headers: authHeaders(admin),
        payload: { grants: [{ membership_id: managerMembership, permissions: ['view', 'approve'] }] },
      });
      expect(failed.statusCode).toBe(500);
    } finally {
      spy.mockRestore();
    }
    const after = await sys.pageGrant.findMany({
      where: { organizationId: orgA, facebookPageId: page1 },
      orderBy: { membershipId: 'asc' },
      select: { membershipId: true, permissions: true },
    });
    expect(after).toEqual(before);
  });

  it('admin.health: anonymous 401, authenticated viewer/admin 200', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/health' })).statusCode).toBe(401);
    const viewer = await login(emails.viewer);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/admin/health',
          headers: { cookie: viewer.cookies },
        })
      ).statusCode,
    ).toBe(200);
    const admin = await login(emails.admin);
    const ok = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/health',
      headers: { cookie: admin.cookies },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().db).toEqual(expect.objectContaining({ ok: true, latencyMs: expect.any(Number) }));
  });

  it('PAGES-01 quản lý group/tag, filter đúng và cross-tenant member trả 404', async () => {
    const admin = await login(emails.admin);
    const groupResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/page-groups',
      headers: authHeaders(admin),
      payload: { name: 'Nhóm PAGES ' + stamp },
    });
    expect(groupResponse.statusCode).toBe(201);
    const groupId = groupResponse.json<{ data: { id: string } }>().data.id;

    const tagResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/page-tags',
      headers: authHeaders(admin),
      payload: { name: 'Tag PAGES ' + stamp },
    });
    expect(tagResponse.statusCode).toBe(201);
    const tagId = tagResponse.json<{ data: { id: string } }>().data.id;

    const members = await app.inject({
      method: 'PUT',
      url: '/api/v1/page-groups/' + groupId + '/members',
      headers: authHeaders(admin),
      payload: { page_ids: [page1] },
    });
    expect(members.statusCode).toBe(200);

    const tagged = await app.inject({
      method: 'PUT',
      url: '/api/v1/pages/' + page1 + '/tags',
      headers: authHeaders(admin),
      payload: { tag_ids: [tagId] },
    });
    expect(tagged.statusCode).toBe(200);

    const filtered = await app.inject({
      method: 'GET',
      url:
        '/api/v1/pages?group_id=' +
        groupId +
        '&tag_id=' +
        tagId +
        '&status=active&q=' +
        encodeURIComponent('E2E Page 1'),
      headers: { cookie: admin.cookies },
    });
    expect(filtered.statusCode).toBe(200);
    expect(
      filtered.json<{
        data: Array<{ id: string; groups: Array<{ id: string }>; tags: Array<{ id: string }> }>;
      }>().data,
    ).toEqual([
      expect.objectContaining({
        id: page1,
        groups: [expect.objectContaining({ id: groupId })],
        tags: [expect.objectContaining({ id: tagId })],
      }),
    ]);

    const crossTenant = await app.inject({
      method: 'PUT',
      url: '/api/v1/page-groups/' + groupId + '/members',
      headers: authHeaders(admin),
      payload: { page_ids: [pageB] },
    });
    expect(crossTenant.statusCode).toBe(404);
  });

  it('PAGES-01 export CSV có BOM và viewer chỉ xuất Page có view grant', async () => {
    const viewer = await login(emails.viewer);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/pages/export.csv',
      headers: { cookie: viewer.cookies },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body.charCodeAt(0)).toBe(0xfeff);
    expect(response.body).toContain('"E2E Page 1"');
    expect(response.body).not.toContain('"E2E Page 2"');
    expect(response.headers['content-disposition']).toContain('attachment; filename="pages-' + orgA + '-');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });

  it('PAGES-01 recheck đổi capability thì emit event; lần không đổi không emit thêm', async () => {
    const admin = await login(emails.admin);
    fake.addPage({
      id: providerPage1,
      name: 'E2E Page 1',
      pageToken: 'fake-recheck-token',
      tasks: ['CREATE_CONTENT', 'ANALYZE', 'MODERATE'],
    });
    await sys.facebookPage.update({
      where: { id: page1 },
      data: {
        capabilities: { canPublish: false, canReadInsights: true, canManageEngagement: true },
      },
    });
    const reveal = vi.spyOn(SecretsService.prototype, 'reveal').mockResolvedValue('fake-user-token');
    try {
      const first = await app.inject({
        method: 'POST',
        url: '/api/v1/pages/' + page1 + '/recheck-capabilities',
        headers: authHeaders(admin),
      });
      expect(first.statusCode).toBe(201);
      expect(reveal).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(String),
        expect.objectContaining({
          resourceType: 'meta_connections',
          aadField: 'user_token',
          capability: 'meta.refresh_capabilities',
        }),
      );
      expect(first.json<{ changed: boolean }>().changed).toBe(true);
      const firstCount = await sys.domainEvent.count({
        where: { organizationId: orgA, type: 'page.capability_changed', aggregateId: page1 },
      });
      expect(firstCount).toBe(1);

      const second = await app.inject({
        method: 'POST',
        url: '/api/v1/pages/' + page1 + '/recheck-capabilities',
        headers: authHeaders(admin),
      });
      expect(second.statusCode).toBe(201);
      expect(second.json<{ changed: boolean }>().changed).toBe(false);
      expect(
        await sys.domainEvent.count({
          where: { organizationId: orgA, type: 'page.capability_changed', aggregateId: page1 },
        }),
      ).toBe(firstCount);

      const page = await sys.facebookPage.findUniqueOrThrow({ where: { id: page1 } });
      const reconnectBefore = await sys.domainEvent.count({
        where: {
          organizationId: orgA,
          type: 'connection.needs_reconnect',
          aggregateId: page.metaConnectionId,
        },
      });
      await sys.metaConnection.update({
        where: { id: page.metaConnectionId },
        data: { status: 'active', lastError: null },
      });
      await sys.facebookPage.update({ where: { id: page1 }, data: { status: 'active' } });
      fake.failNext('checkCapabilities', 'PERMISSION');
      fake.failNext('checkCapabilities', 'PERMISSION');
      const [parallelA, parallelB] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/pages/' + page1 + '/recheck-capabilities',
          headers: authHeaders(admin),
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/pages/' + page1 + '/recheck-capabilities',
          headers: authHeaders(admin),
        }),
      ]);
      expect([parallelA.statusCode, parallelB.statusCode]).toEqual([502, 502]);
      expect(
        await sys.domainEvent.count({
          where: {
            organizationId: orgA,
            type: 'connection.needs_reconnect',
            aggregateId: page.metaConnectionId,
          },
        }),
      ).toBe(reconnectBefore + 1);
    } finally {
      reveal.mockRestore();
    }
  });

  it('recheck 190/PERMISSION đánh dấu reconnect đúng trạng thái và chỉ emit event một lần', async () => {
    const admin = await login(emails.admin);
    const page = await sys.facebookPage.findUniqueOrThrow({ where: { id: page1 } });
    const reconnectBefore = await sys.domainEvent.count({
      where: {
        organizationId: orgA,
        type: 'connection.needs_reconnect',
        aggregateId: page.metaConnectionId,
      },
    });
    const reveal = vi.spyOn(SecretsService.prototype, 'reveal').mockResolvedValue('fake-user-token');
    try {
      await sys.metaConnection.update({
        where: { id: page.metaConnectionId },
        data: { status: 'active', lastError: null },
      });
      await sys.facebookPage.update({ where: { id: page1 }, data: { status: 'active' } });
      fake.failNext('checkCapabilities', 'PERMISSION', undefined, 190);
      const expired = await app.inject({
        method: 'POST',
        url: '/api/v1/pages/' + page1 + '/recheck-capabilities',
        headers: authHeaders(admin),
      });
      expect(expired.statusCode).toBe(502);
      expect((await sys.facebookPage.findUniqueOrThrow({ where: { id: page1 } })).status).toBe(
        'disconnected',
      );
      expect(
        (await sys.metaConnection.findUniqueOrThrow({ where: { id: page.metaConnectionId } })).status,
      ).toBe('needs_reconnect');
      const firstCount = await sys.domainEvent.count({
        where: {
          organizationId: orgA,
          type: 'connection.needs_reconnect',
          aggregateId: page.metaConnectionId,
        },
      });
      expect(firstCount).toBe(reconnectBefore + 1);

      await sys.facebookPage.update({ where: { id: page1 }, data: { status: 'active' } });
      const callsBefore = fake.callCount('checkCapabilities');
      const denied = await app.inject({
        method: 'POST',
        url: '/api/v1/pages/' + page1 + '/recheck-capabilities',
        headers: authHeaders(admin),
      });
      expect(denied.statusCode).toBe(502);
      // A non-active connection is rejected before token reveal or any Graph call.
      expect(fake.callCount('checkCapabilities')).toBe(callsBefore);
      expect((await sys.facebookPage.findUniqueOrThrow({ where: { id: page1 } })).status).toBe('active');
      expect(
        await sys.domainEvent.count({
          where: {
            organizationId: orgA,
            type: 'connection.needs_reconnect',
            aggregateId: page.metaConnectionId,
          },
        }),
      ).toBe(firstCount);
    } finally {
      reveal.mockRestore();
    }
  });
});

async function login(email: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password, organizationSlug: 'rbac-a-' + stamp },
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
