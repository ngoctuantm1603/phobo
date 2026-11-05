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
});

async function login(email: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password, organizationSlug: `org-a-${stamp}` },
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
