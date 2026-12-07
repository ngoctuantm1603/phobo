import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { FakeAiAdapter } from '@phobo/ai-adapter';
import { systemContext } from '@phobo/shared';
import { createApp } from '../app.js';
import { getConfig } from '../config.js';

const sys = createSystemClient(systemContext('caption-test'));
const stamp = Date.now();
const password = 'Caption-Test-Strong-Password!';
const slug = 'caption-test-' + stamp;
let app: Awaited<ReturnType<typeof createApp>>;
let orgId: string;
let otherOrgId: string;
let brandId: string;
let blockedId: string;
let foreignId: string;
const users: string[] = [];
const originalProvider = getConfig().AI_PROVIDER;
const originalDisabled = getConfig().AI_EXAMPLES_DISABLED_BRANDS;
let editor: Record<string, string>;
let viewer: Record<string, string>;
const brief = 'Giới thiệu sản phẩm mới của thương hiệu';

beforeAll(async () => {
  getConfig().AI_PROVIDER = 'fake';
  getConfig().AI_EXAMPLES_DISABLED_BRANDS = ['blocked'];
  app = await createApp();
  await app.init();
  orgId = (await sys.organization.create({ data: { name: 'Caption test', slug } })).id;
  otherOrgId = (await sys.organization.create({ data: { name: 'Other', slug: slug + '-other' } })).id;
  for (const role of ['editor', 'viewer'] as const) {
    const email = slug + '-' + role + '@test.local';
    const user = await sys.user.create({
      data: { email, passwordHash: await hashPassword(password), displayName: role },
    });
    users.push(user.id);
    await sys.membership.create({
      data: { organizationId: orgId, userId: user.id, role, acceptedAt: new Date() },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password, organizationSlug: slug },
    });
    expect(response.statusCode).toBe(200);
    const cookies = response.headers['set-cookie'];
    const headers = {
      cookie: (Array.isArray(cookies) ? cookies : [String(cookies)]).map((x) => x.split(';')[0]).join('; '),
      'x-csrf-token': response.json().csrfToken,
    };
    if (role === 'editor') editor = headers;
    else viewer = headers;
  }
  brandId = (
    await sys.brand.create({ data: { organizationId: orgId, name: 'Example brand', slug: 'allowed' } })
  ).id;
  blockedId = (
    await sys.brand.create({ data: { organizationId: orgId, name: 'Blocked brand', slug: 'blocked' } })
  ).id;
  foreignId = (await sys.brand.create({ data: { organizationId: otherOrgId, name: 'Other', slug: 'other' } }))
    .id;
  for (const id of [brandId, blockedId]) {
    const item = await sys.contentItem.create({
      data: {
        organizationId: orgId,
        brandId: id,
        title: 'Approved example',
        contentType: 'text',
        createdBy: users[0]!,
      },
    });
    const version = await sys.contentVersion.create({
      data: {
        organizationId: orgId,
        contentItemId: item.id,
        versionNo: 1,
        body: 'Approved example text',
        createdBy: users[0]!,
      },
    });
    await sys.contentItem.update({
      where: { id: item.id },
      data: { currentVersionId: version.id, status: 'approved' },
    });
  }
});
afterAll(async () => {
  getConfig().AI_PROVIDER = originalProvider;
  getConfig().AI_EXAMPLES_DISABLED_BRANDS = originalDisabled;
  await app?.close();
  await deleteTestOrgs([orgId, otherOrgId].filter(Boolean));
  await deleteTestUsers(users);
  await disconnectPrisma();
});
function generate(headers = editor, id = brandId, useExamples = true) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/content/ai/caption-drafts',
    headers,
    payload: { brandId: id, brief, tone: 'than_thien', length: 'vua', count: 3, useExamples },
  });
}
describe('AI caption integration', () => {
  it('checks permissions, tenant, privacy, audit, off mode and rate limit', async () => {
    expect((await generate(viewer)).statusCode).toBe(403);
    expect((await generate(editor, foreignId)).statusCode).toBe(404);
    const spy = vi.spyOn(FakeAiAdapter.prototype, 'generateCaptions');
    try {
      const success = await generate();
      expect(success.statusCode).toBe(200);
      expect(success.json()).toMatchObject({ model: 'fake', examplesUsed: 1 });
      expect(success.json().drafts).toHaveLength(3);
      expect(spy.mock.calls.at(-1)?.[0].examples).toEqual(['Approved example text']);
      expect((await generate(editor, brandId, false)).json().examplesUsed).toBe(0);
      expect(spy.mock.calls.at(-1)?.[0].examples).toEqual([]);
      expect((await generate(editor, blockedId, true)).json().examplesUsed).toBe(0);
      expect(spy.mock.calls.at(-1)?.[0].examples).toEqual([]);
      const status = await app.inject({
        method: 'GET',
        url: '/api/v1/content/ai/status?brandId=' + blockedId,
        headers: editor,
      });
      expect(status.json()).toMatchObject({ enabled: true, examplesAllowed: false });
      const audit = await sys.auditLog.findMany({
        where: { organizationId: orgId, action: 'ai.caption_generated' },
      });
      expect(audit).toHaveLength(3);
      expect(audit[0]?.payload).toMatchObject({ model: 'fake', count: 3, briefLength: brief.length });
      expect(JSON.stringify(audit.map((x) => x.payload))).not.toContain(brief);
      getConfig().AI_PROVIDER = 'off';
      expect((await generate()).statusCode).toBe(503);
      getConfig().AI_PROVIDER = 'fake';
      for (let i = 3; i < 20; i++) expect((await generate()).statusCode).toBe(200);
      const limited = await generate();
      expect(limited.statusCode).toBe(429);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
  });
});
