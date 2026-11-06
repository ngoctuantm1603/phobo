import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('org-e2e-setup'));
let app: Awaited<ReturnType<typeof createApp>>;
let orgA = '';
let orgB = '';
let ownerMembershipId = '';
let editorMembershipId = '';
const createdUsers: string[] = [];
const stamp = Date.now();
const ownerEmail = `org-owner-${stamp}@test.local`;
const editorEmail = `org-editor-${stamp}@test.local`;
const password = 'Org-01-Test-Password!';
const invitationRateLimitIp = `203.0.113.${((stamp + 73) % 200) + 20}`;

beforeAll(async () => {
  app = await createApp();
  await app.init();
  const a = await sys.organization.create({ data: { name: 'Org A', slug: `org-a-${stamp}` } });
  const b = await sys.organization.create({ data: { name: 'Org B', slug: `org-b-${stamp}` } });
  orgA = a.id;
  orgB = b.id;
  const owner = await sys.user.create({
    data: { email: ownerEmail, passwordHash: await hashPassword(password), displayName: 'Owner A' },
  });
  const editor = await sys.user.create({
    data: { email: editorEmail, passwordHash: await hashPassword(password), displayName: 'Editor A' },
  });
  createdUsers.push(owner.id, editor.id);
  const om = await sys.membership.create({
    data: { organizationId: orgA, userId: owner.id, role: 'owner', acceptedAt: new Date() },
  });
  const em = await sys.membership.create({
    data: { organizationId: orgA, userId: editor.id, role: 'editor', acceptedAt: new Date() },
  });
  ownerMembershipId = om.id;
  editorMembershipId = em.id;
  await sys.membership.create({
    data: { organizationId: orgB, userId: owner.id, role: 'admin', acceptedAt: new Date(Date.now() + 1000) },
  });
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers(createdUsers);
  await disconnectPrisma();
});

describe('ORG-01 e2e', () => {
  it('owner CRUD brand; editor bị 403; cross-tenant brand trả 404', async () => {
    const owner = await login(ownerEmail);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/org/brands',
      headers: authHeaders(owner),
      payload: { name: 'Ribeto Test', slug: `ribeto-${stamp}`, color: '#111111' },
    });
    expect(created.statusCode).toBe(201);
    const brand = created.json<{ id: string; organizationId: string }>();
    expect(brand.organizationId).toBe(orgA);

    const editor = await login(editorEmail);
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/v1/org/brands',
      headers: authHeaders(editor),
      payload: { name: 'No', slug: `no-${stamp}` },
    });
    expect(forbidden.statusCode).toBe(403);

    const switched = await switchOrg(owner, orgB);
    const cross = await app.inject({
      method: 'GET',
      url: `/api/v1/org/brands/${brand.id}`,
      headers: { cookie: switched.cookies },
    });
    expect(cross.statusCode).toBe(404);
  });

  it('API-REV-01: vai trò đọc brands/members/content/media; email thành viên che theo quyền', async () => {
    const roles = ['admin', 'manager', 'operator', 'viewer'] as const;
    const accounts = await Promise.all(
      roles.map(async (role) => {
        const email = `org-api-rev-${role}-${stamp}@test.local`;
        const user = await sys.user.create({
          data: { email, passwordHash: await hashPassword(password), displayName: `Role ${role}` },
        });
        createdUsers.push(user.id);
        await sys.membership.create({
          data: { organizationId: orgA, userId: user.id, role, acceptedAt: new Date() },
        });
        return { role, email };
      }),
    );
    const owner = await login(ownerEmail);
    const editor = await login(editorEmail);
    const ownerMembers = await app.inject({
      method: 'GET',
      url: '/api/v1/org/members',
      headers: { cookie: owner.cookies },
    });
    expect(ownerMembers.statusCode).toBe(200);
    const fullEmail = ownerMembers
      .json<{ data: { email: string }[] }>()
      .data.find((m) => m.email === editorEmail);
    expect(fullEmail?.email).toBe(editorEmail);

    const brand = await app.inject({
      method: 'POST',
      url: '/api/v1/org/brands',
      headers: authHeaders(owner),
      payload: { name: 'API Revision', slug: `api-revision-${stamp}` },
    });
    expect(brand.statusCode).toBe(201);
    const brandId = brand.json<{ id: string }>().id;
    const content = await app.inject({
      method: 'POST',
      url: '/api/v1/content',
      headers: authHeaders(editor),
      payload: { title: 'API revision content', content_type: 'text', body: 'visible' },
    });
    expect(content.statusCode).toBe(201);
    const contentId = content.json<{ data: { id: string } }>().data.id;
    const media = await sys.mediaAsset.create({
      data: {
        organizationId: orgA,
        uploadedBy: (await sys.membership.findUniqueOrThrow({ where: { id: editorMembershipId } })).userId,
        kind: 'image',
        storageKey: `${orgA}/api-revision-${stamp}.png`,
        originalName: 'revision.png',
        mime: 'image/png',
        sizeBytes: 10n,
        sha256: `api-revision-${stamp}`,
        status: 'ready',
      },
    });

    for (const account of [
      { role: 'owner', email: ownerEmail },
      { role: 'editor', email: editorEmail },
      ...accounts,
    ]) {
      const auth =
        account.role === 'owner' ? owner : account.role === 'editor' ? editor : await login(account.email);
      for (const url of [
        '/api/v1/org/brands',
        `/api/v1/org/brands/${brandId}`,
        '/api/v1/content',
        `/api/v1/content/${contentId}`,
        `/api/v1/content/${contentId}/versions`,
        '/api/v1/media',
        `/api/v1/media/${media.id}`,
      ]) {
        const response = await app.inject({ method: 'GET', url, headers: { cookie: auth.cookies } });
        expect(response.statusCode, `${account.role} GET ${url}`).toBe(200);
      }
      const members = await app.inject({
        method: 'GET',
        url: '/api/v1/org/members',
        headers: { cookie: auth.cookies },
      });
      const canReadMembers = !['operator', 'viewer'].includes(account.role);
      expect(members.statusCode, `${account.role} GET members`).toBe(canReadMembers ? 200 : 403);
      if (canReadMembers) {
        const emails = members.json<{ data: { email: string }[] }>().data.map((m) => m.email);
        expect(emails).toContain(['owner', 'admin'].includes(account.role) ? editorEmail : `o***@test.local`);
        if (!['owner', 'admin'].includes(account.role)) expect(emails).not.toContain(editorEmail);
      }
      if (['viewer', 'operator'].includes(account.role)) {
        const denied = await app.inject({
          method: 'POST',
          url: '/api/v1/content',
          headers: authHeaders(auth),
          payload: { title: 'Forbidden', content_type: 'text', body: 'nope' },
        });
        expect(denied.statusCode, `${account.role} POST content`).toBe(403);
      }
    }

    const ownerInB = await switchOrg(owner, orgB);
    for (const url of [
      `/api/v1/org/brands/${brandId}`,
      `/api/v1/content/${contentId}`,
      `/api/v1/media/${media.id}`,
    ]) {
      const response = await app.inject({ method: 'GET', url, headers: { cookie: ownerInB.cookies } });
      expect(response.statusCode, `cross-tenant GET ${url}`).toBe(404);
    }
  });

  it('DELETE brand đang được tham chiếu trả 409 BRAND_IN_USE trước khi chạm FK', async () => {
    const owner = await login(ownerEmail);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/org/brands',
      headers: authHeaders(owner),
      payload: { name: 'Brand In Use', slug: `brand-in-use-${stamp}` },
    });
    expect(created.statusCode).toBe(201);
    const brand = created.json<{ id: string }>();
    const connection = await sys.metaConnection.create({
      data: {
        organizationId: orgA,
        connectedByUserId: (await sys.membership.findUniqueOrThrow({ where: { id: ownerMembershipId } }))
          .userId,
        providerUserId: `brand-in-use-provider-${stamp}`,
        providerAppId: 'test-app',
        userTokenEnc: 'enc:test',
      },
    });
    await sys.facebookPage.create({
      data: {
        organizationId: orgA,
        brandId: brand.id,
        metaConnectionId: connection.id,
        providerPageId: `brand-in-use-page-${stamp}`,
        name: 'Brand In Use Page',
        pageTokenEnc: 'enc:page',
      },
    });
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/org/brands/${brand.id}`,
      headers: authHeaders(owner),
    });
    expect(response.statusCode).toBe(409);
    expect(response.json<{ error: { code: string } }>().error.code).toBe('BRAND_IN_USE');
    expect(await sys.brand.findUnique({ where: { id: brand.id } })).not.toBeNull();
  });

  it('invitation mới: tạo → accept → token dùng lại 404; audit không lộ token/email đầy đủ', async () => {
    const owner = await login(ownerEmail);
    const invitedEmail = `invite-${stamp}@test.local`;
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/org/invitations',
      headers: authHeaders(owner),
      payload: { email: invitedEmail, role: 'viewer' },
    });
    expect(created.statusCode).toBe(201);
    const invitation = created.json<{ invitationId: string; acceptUrl: string }>();
    expect(invitation.acceptUrl).toMatch(/^\/invite\/[A-Za-z0-9_-]+$/);
    const token = invitation.acceptUrl.split('/').pop()!;

    const accepted = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/${token}/accept`,
      payload: { displayName: 'Invited User', password: 'Invited-Password-123!' },
    });
    expect(accepted.statusCode).toBe(200);
    expect(cookieHeader(accepted.headers['set-cookie'])).toContain('phobo_sid=');
    const acceptedBody = accepted.json<{ user: { id: string; email: string }; organizationId: string }>();
    expect(acceptedBody.organizationId).toBe(orgA);
    expect(acceptedBody.user.email).toBe(invitedEmail);
    createdUsers.push(acceptedBody.user.id);

    const again = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/${token}/accept`,
      payload: {},
    });
    expect(again.statusCode).toBe(404);

    const audits = await sys.auditLog.findMany({
      where: { organizationId: orgA, action: { in: ['invitation.create', 'invitation.accept'] } },
    });
    const serialized = JSON.stringify(audits);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain(invitedEmail);
  });

  it('existing user phải xác thực; 401 không consume token; password đúng thì accept được', async () => {
    const existingEmail = `existing-pass-${stamp}@test.local`;
    const existing = await sys.user.create({
      data: {
        email: existingEmail,
        passwordHash: await hashPassword(password),
        displayName: 'Existing User',
      },
    });
    createdUsers.push(existing.id);
    const owner = await login(ownerEmail);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/org/invitations',
      headers: authHeaders(owner),
      payload: { email: existingEmail, role: 'viewer' },
    });
    expect(created.statusCode).toBe(201);
    const invitation = created.json<{ invitationId: string; acceptUrl: string }>();
    const token = invitation.acceptUrl.split('/').pop()!;

    const missingAuth = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/${token}/accept`,
      payload: {},
    });
    expect(missingAuth.statusCode).toBe(401);
    expect(missingAuth.json<{ error: { details?: { reason?: string } } }>().error.details?.reason).toBe(
      'EXISTING_USER_AUTH_REQUIRED',
    );
    expect(
      (await sys.invitation.findUnique({ where: { id: invitation.invitationId } }))?.acceptedAt,
    ).toBeNull();

    const accepted = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/${token}/accept`,
      payload: { password },
    });
    expect(accepted.statusCode).toBe(200);
    const membership = await sys.membership.findFirst({
      where: { organizationId: orgA, userId: existing.id },
    });
    expect(membership?.acceptedAt).not.toBeNull();
    expect(membership?.disabledAt).toBeNull();
  });

  it('existing user accept bằng password dùng cùng email+IP rate limit như login', async () => {
    const existingEmail = `existing-rate-${stamp}@test.local`;
    const existing = await sys.user.create({
      data: {
        email: existingEmail,
        passwordHash: await hashPassword(password),
        displayName: 'Existing Rate User',
      },
    });
    createdUsers.push(existing.id);
    const owner = await login(ownerEmail);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/org/invitations',
      headers: authHeaders(owner),
      payload: { email: existingEmail, role: 'viewer' },
    });
    expect(created.statusCode).toBe(201);
    const invitation = created.json<{ invitationId: string; acceptUrl: string }>();
    const token = invitation.acceptUrl.split('/').pop()!;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/invitations/${token}/accept`,
        remoteAddress: invitationRateLimitIp,
        payload: { password: 'wrong-password' },
      });
      expect(response.statusCode).toBe(attempt === 5 ? 429 : 401);
    }
    expect(
      (await sys.invitation.findUnique({ where: { id: invitation.invitationId } }))?.acceptedAt,
    ).toBeNull();
  });

  it('existing user có session hợp lệ của chính mình thì accept và rotate session sang org mời', async () => {
    const existingEmail = `existing-session-${stamp}@test.local`;
    const existing = await sys.user.create({
      data: { email: existingEmail, passwordHash: await hashPassword(password), displayName: 'Session User' },
    });
    createdUsers.push(existing.id);
    await sys.membership.create({
      data: { organizationId: orgB, userId: existing.id, role: 'viewer', acceptedAt: new Date() },
    });
    const existingAuth = await loginAt(existingEmail, `org-b-${stamp}`);
    const owner = await login(ownerEmail);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/org/invitations',
      headers: authHeaders(owner),
      payload: { email: existingEmail, role: 'editor' },
    });
    const token = created.json<{ acceptUrl: string }>().acceptUrl.split('/').pop()!;

    const accepted = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/${token}/accept`,
      headers: { cookie: existingAuth.cookies },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: existingAuth.cookies } }))
        .statusCode,
    ).toBe(401);
    const rotatedCookies = cookieHeader(accepted.headers['set-cookie']);
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: rotatedCookies },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json<{ organization: { id: string } }>().organization.id).toBe(orgA);
  });

  it('invitation mới cùng email revoke link pending cũ; membership disabled không tự enable khi accept', async () => {
    const owner = await login(ownerEmail);
    const duplicateEmail = `duplicate-${stamp}@test.local`;
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/org/invitations',
      headers: authHeaders(owner),
      payload: { email: duplicateEmail, role: 'viewer' },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/org/invitations',
      headers: authHeaders(owner),
      payload: { email: duplicateEmail, role: 'editor' },
    });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    const firstToken = first.json<{ acceptUrl: string }>().acceptUrl.split('/').pop()!;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/invitations/${firstToken}/accept`,
          payload: { displayName: 'Old Link', password: 'Duplicate-Password-123!' },
        })
      ).statusCode,
    ).toBe(404);

    const disabledEmail = `disabled-${stamp}@test.local`;
    const disabledUser = await sys.user.create({
      data: {
        email: disabledEmail,
        passwordHash: await hashPassword(password),
        displayName: 'Disabled User',
      },
    });
    createdUsers.push(disabledUser.id);
    const disabledMembership = await sys.membership.create({
      data: {
        organizationId: orgA,
        userId: disabledUser.id,
        role: 'viewer',
        acceptedAt: new Date(),
        disabledAt: new Date(),
      },
    });
    const disabledInvite = await app.inject({
      method: 'POST',
      url: '/api/v1/org/invitations',
      headers: authHeaders(owner),
      payload: { email: disabledEmail, role: 'editor' },
    });
    const disabledToken = disabledInvite.json<{ acceptUrl: string }>().acceptUrl.split('/').pop()!;
    const disabledAccept = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/${disabledToken}/accept`,
      payload: { password },
    });
    expect(disabledAccept.statusCode).toBe(409);
    expect(disabledAccept.json<{ error: { details?: { reason?: string } } }>().error.details?.reason).toBe(
      'MEMBERSHIP_DISABLED',
    );
    expect(
      (await sys.membership.findUnique({ where: { id: disabledMembership.id } }))?.disabledAt,
    ).not.toBeNull();
  });

  it('disable member thu hồi session ngay; enable thì login lại được', async () => {
    const owner = await login(ownerEmail);
    const editor = await login(editorEmail);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: editor.cookies } }))
        .statusCode,
    ).toBe(200);

    const disabled = await app.inject({
      method: 'PATCH',
      url: `/api/v1/org/members/${editorMembershipId}`,
      headers: authHeaders(owner),
      payload: { disabled: true },
    });
    expect(disabled.statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: editor.cookies } }))
        .statusCode,
    ).toBe(401);

    const enabled = await app.inject({
      method: 'PATCH',
      url: `/api/v1/org/members/${editorMembershipId}`,
      headers: authHeaders(owner),
      payload: { disabled: false },
    });
    expect(enabled.statusCode).toBe(200);
    expect((await login(editorEmail)).cookies).toContain('phobo_sid=');
  });

  it('owner cuối cùng không tự disable/hạ role', async () => {
    const owner = await login(ownerEmail);
    const disabled = await app.inject({
      method: 'PATCH',
      url: `/api/v1/org/members/${ownerMembershipId}`,
      headers: authHeaders(owner),
      payload: { disabled: true },
    });
    expect(disabled.statusCode).toBe(409);
    expect(disabled.json<{ error: { details?: { reason?: string } } }>().error.details?.reason).toBe(
      'LAST_OWNER',
    );

    const demoted = await app.inject({
      method: 'PATCH',
      url: `/api/v1/org/members/${ownerMembershipId}`,
      headers: authHeaders(owner),
      payload: { role: 'admin' },
    });
    expect(demoted.statusCode).toBe(409);
  });

  it('PATCH member của organization khác trả 404', async () => {
    const owner = await login(ownerEmail);
    const crossMembership = await sys.membership.findFirstOrThrow({
      where: { organizationId: orgB, user: { email: ownerEmail } },
    });
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/org/members/${crossMembership.id}`,
      headers: authHeaders(owner),
      payload: { role: 'viewer' },
    });
    expect(response.statusCode).toBe(404);
  });
});

async function login(email: string) {
  return loginAt(email, `org-a-${stamp}`);
}

async function loginAt(email: string, organizationSlug: string) {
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

async function switchOrg(auth: { cookies: string; csrf: string }, organizationId: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/switch-org',
    headers: authHeaders(auth),
    payload: { organizationId },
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
  return values.map((v) => v.split(';', 1)[0]).join('; ');
}
