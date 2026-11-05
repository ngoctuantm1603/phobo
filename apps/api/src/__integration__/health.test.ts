import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../app.js';
import type { MetaApiError } from '@phobo/meta-adapter';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import { META_ADAPTER } from '../meta/meta.tokens.js';
import { UnconfiguredMetaAdapter } from '../meta/unconfigured-meta.adapter.js';

let app: NestFastifyApplication;
const sys = createSystemClient(systemContext('meta-unconfigured-boot-test'));
const stamp = Date.now();
const email = `meta-unconfigured-${stamp}@test.local`;
const password = 'Meta-Unconfigured-Test-Password!';
let orgId = '';
let userId = '';

beforeAll(async () => {
  const id = process.env.META_APP_ID;
  const secret = process.env.META_APP_SECRET;
  delete process.env.META_APP_ID;
  delete process.env.META_APP_SECRET;
  try {
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const org = await sys.organization.create({
      data: { name: 'Meta unconfigured', slug: `meta-unconfigured-${stamp}` },
    });
    orgId = org.id;
    const user = await sys.user.create({
      data: { email, passwordHash: await hashPassword(password), displayName: 'Test admin' },
    });
    userId = user.id;
    await sys.membership.create({
      data: { organizationId: orgId, userId, role: 'admin', acceptedAt: new Date() },
    });
  } finally {
    if (id === undefined) delete process.env.META_APP_ID;
    else process.env.META_APP_ID = id;
    if (secret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = secret;
  }
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgId]);
  await deleteTestUsers([userId]);
  await disconnectPrisma();
});

describe('GET /api/v1/admin/health', () => {
  it('boots with missing Meta app credentials; provider operations fail NOT_SENT', async () => {
    const adapter = app.get(META_ADAPTER);
    expect(adapter).toBeInstanceOf(UnconfiguredMetaAdapter);
    await expect(adapter.listManagedPages('unused')).rejects.toMatchObject({
      name: 'MetaApiError',
      kind: 'NOT_SENT',
      message: 'META_NOT_CONFIGURED',
    } satisfies Partial<MetaApiError>);
  });
  it('serves authorized health 200 and Meta connect 503 without Meta credentials', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password, organizationSlug: `meta-unconfigured-${stamp}` },
    });
    expect(login.statusCode).toBe(200);
    const raw = login.headers['set-cookie'];
    const cookies = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => value.split(';', 1)[0])
      .join('; ');
    const health = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/health',
      headers: { cookie: cookies },
    });
    expect(health.statusCode).toBe(200);
    const connect = await app.inject({
      method: 'GET',
      url: '/api/v1/meta/connect/start',
      headers: { cookie: cookies },
    });
    expect(connect.statusCode).toBe(503);
    expect(connect.json()).toMatchObject({
      error: { code: 'META_UNAVAILABLE', message: 'META_NOT_CONFIGURED' },
    });
  });
  it('anonymous bị 401 vì health yêu cầu session hợp lệ', async () => {
    const res = await app
      .getHttpAdapter()
      .getInstance()
      .inject({ method: 'GET', url: '/api/v1/admin/health' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('UNAUTHENTICATED');
  });
  it('route lạ trả error envelope', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/api/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });
});
