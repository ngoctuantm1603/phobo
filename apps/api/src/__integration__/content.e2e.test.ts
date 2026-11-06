import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext, tenantContext } from '@phobo/shared';
import { createApp } from '../app.js';
import { ContentService } from '../content/content.service.js';

const sys = createSystemClient(systemContext('content-e2e-setup'));
const stamp = Date.now();
const password = 'CONTENT-01-Strong-Password!';
const editorEmail = 'content-editor-' + stamp + '@test.local';
const managerEmail = 'content-manager-' + stamp + '@test.local';
const otherEmail = 'content-other-' + stamp + '@test.local';
let app: Awaited<ReturnType<typeof createApp>>;
let orgA = '';
let orgB = '';
let editorId = '';
let managerId = '';
let managerMembershipId = '';
let otherId = '';
let pageA = '';
let mediaB = '';

beforeAll(async () => {
  app = await createApp();
  await app.init();
  const [a, b] = await Promise.all([
    sys.organization.create({ data: { name: 'Content A', slug: 'content-a-' + stamp } }),
    sys.organization.create({ data: { name: 'Content B', slug: 'content-b-' + stamp } }),
  ]);
  orgA = a.id;
  orgB = b.id;
  const [editor, manager, other] = await Promise.all([
    sys.user.create({
      data: { email: editorEmail, passwordHash: await hashPassword(password), displayName: 'Content Editor' },
    }),
    sys.user.create({
      data: {
        email: managerEmail,
        passwordHash: await hashPassword(password),
        displayName: 'Content Manager',
      },
    }),
    sys.user.create({
      data: { email: otherEmail, passwordHash: await hashPassword(password), displayName: 'Content Other' },
    }),
  ]);
  editorId = editor.id;
  managerId = manager.id;
  otherId = other.id;
  const memberships = await Promise.all([
    sys.membership.create({
      data: { organizationId: orgA, userId: editor.id, role: 'editor', acceptedAt: new Date() },
    }),
    sys.membership.create({
      data: { organizationId: orgA, userId: manager.id, role: 'manager', acceptedAt: new Date() },
    }),
    sys.membership.create({
      data: { organizationId: orgB, userId: other.id, role: 'admin', acceptedAt: new Date() },
    }),
  ]);
  managerMembershipId = memberships[1]!.id;
  const connectionA = await sys.metaConnection.create({
    data: {
      organizationId: orgA,
      connectedByUserId: manager.id,
      providerUserId: 'content-a-provider',
      providerAppId: 'app',
      userTokenEnc: 'enc:v1:test',
    },
  });
  const connectionB = await sys.metaConnection.create({
    data: {
      organizationId: orgB,
      connectedByUserId: other.id,
      providerUserId: 'content-b-provider',
      providerAppId: 'app',
      userTokenEnc: 'enc:v1:test',
    },
  });
  const page = await sys.facebookPage.create({
    data: {
      organizationId: orgA,
      metaConnectionId: connectionA.id,
      providerPageId: 'content-page-a',
      name: 'Content Page A',
      pageTokenEnc: 'enc:v1:test',
      status: 'active',
    },
  });
  pageA = page.id;
  await sys.facebookPage.create({
    data: {
      organizationId: orgB,
      metaConnectionId: connectionB.id,
      providerPageId: 'content-page-b',
      name: 'Content Page B',
      pageTokenEnc: 'enc:v1:test',
      status: 'active',
    },
  });
  const foreignMedia = await sys.mediaAsset.create({
    data: {
      organizationId: orgB,
      uploadedBy: other.id,
      kind: 'image',
      storageKey: orgB + '/foreign.png',
      originalName: 'foreign.png',
      mime: 'image/png',
      sizeBytes: 12n,
      sha256: 'foreign-' + stamp,
      status: 'ready',
    },
  });
  mediaB = foreignMedia.id;
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers([editorId, managerId, otherId]);
  await disconnectPrisma();
});

describe('CONTENT-01 API workflow', () => {
  it('draft → variant → submit → approve; version mới về draft; stale/self/cross-tenant bị chặn', async () => {
    const editor = await login(editorEmail, 'content-a-' + stamp);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/content',
      headers: authHeaders(editor),
      payload: {
        title: 'Bài text',
        content_type: 'text',
        body: 'Nội dung gốc',
        seed_comments: ['seed 1'],
      },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json<{
      data: { id: string; currentVersion: { id: string }; status: string };
    }>();
    const itemId = createdBody.data.id;
    const version1 = createdBody.data.currentVersion.id;
    expect(createdBody.data.status).toBe('draft');

    const variant = await app.inject({
      method: 'PUT',
      url: '/api/v1/content/' + itemId + '/variants/' + pageA,
      headers: authHeaders(editor),
      payload: { body_override: 'Nội dung riêng Page A', media_mode: 'inherit' },
    });
    expect(variant.statusCode).toBe(200);

    const submit = await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + itemId + '/submit',
      headers: authHeaders(editor),
    });
    expect(submit.statusCode).toBe(201);

    const manager = await login(managerEmail, 'content-a-' + stamp);
    const noGrant = await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + itemId + '/approve',
      headers: authHeaders(manager),
      payload: { version_id: version1 },
    });
    expect(noGrant.statusCode).toBe(403);

    await sys.pageGrant.create({
      data: {
        organizationId: orgA,
        membershipId: managerMembershipId,
        facebookPageId: pageA,
        permissions: ['approve', 'view'],
        grantedBy: managerId,
      },
    });
    const approved = await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + itemId + '/approve',
      headers: authHeaders(manager),
      payload: { version_id: version1 },
    });
    expect(approved.statusCode).toBe(201);

    const resolved = await app
      .get(ContentService)
      .resolveForPage(tenantContext(orgA, managerId), itemId, pageA);
    expect(resolved).toMatchObject({
      versionId: version1,
      contentType: 'text',
      body: 'Nội dung riêng Page A',
      seedComments: ['seed 1'],
    });
    expect(resolved.approvalId).toBeTruthy();

    const version2Response = await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + itemId + '/versions',
      headers: authHeaders(editor),
      payload: { body: 'Nội dung version 2', change_note: 'sửa' },
    });
    expect(version2Response.statusCode).toBe(201);
    const version2 = version2Response.json<{ data: { id: string; versionNo: number } }>().data;
    expect(version2.versionNo).toBe(2);
    const detail = await app.inject({
      method: 'GET',
      url: '/api/v1/content/' + itemId,
      headers: { cookie: editor.cookies },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json<{ data: { status: string; currentVersionId: string } }>().data).toMatchObject({
      status: 'draft',
      currentVersionId: version2.id,
    });

    const stale = await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + itemId + '/approve',
      headers: authHeaders(manager),
      payload: { version_id: version1 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json<{ error: { code: string } }>().error.code).toBe('STALE_VERSION');

    const foreignMedia = await app.inject({
      method: 'PUT',
      url: '/api/v1/content/' + itemId + '/variants/' + pageA,
      headers: authHeaders(editor),
      payload: { media_mode: 'override', media_ids: [mediaB] },
    });
    expect(foreignMedia.statusCode).toBe(404);

    const submitV2 = await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + itemId + '/submit',
      headers: authHeaders(editor),
    });
    expect(submitV2.statusCode).toBe(201);
    const editorSelf = await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + itemId + '/approve',
      headers: authHeaders(editor),
      payload: { version_id: version2.id },
    });
    expect(editorSelf.statusCode).toBe(403);

    const other = await login(otherEmail, 'content-b-' + stamp);
    const cross = await app.inject({
      method: 'GET',
      url: '/api/v1/content/' + itemId,
      headers: { cookie: other.cookies },
    });
    expect(cross.statusCode).toBe(404);

    expect(
      await sys.domainEvent.count({
        where: {
          organizationId: orgA,
          aggregateId: itemId,
          type: { in: ['content.submitted', 'content.approved'] },
        },
      }),
    ).toBeGreaterThanOrEqual(2);
    expect(
      await sys.auditLog.count({
        where: { organizationId: orgA, targetId: itemId, action: { startsWith: 'content.' } },
      }),
    ).toBeGreaterThanOrEqual(5);
  });

  it('cho phép video/reel và story image hoặc video với đúng một media ready', async () => {
    const editor = await login(editorEmail, 'content-a-' + stamp);
    const [video, image, processingVideo] = await Promise.all([
      sys.mediaAsset.create({
        data: {
          organizationId: orgA,
          uploadedBy: editorId,
          kind: 'video',
          storageKey: orgA + '/content-video-' + stamp + '.mp4',
          originalName: 'video.mp4',
          mime: 'video/mp4',
          sizeBytes: 1024n,
          sha256: 'content-video-' + stamp,
          durationMs: 60_000,
          status: 'ready',
        },
      }),
      sys.mediaAsset.create({
        data: {
          organizationId: orgA,
          uploadedBy: editorId,
          kind: 'image',
          storageKey: orgA + '/content-story-' + stamp + '.png',
          originalName: 'story.png',
          mime: 'image/png',
          sizeBytes: 512n,
          sha256: 'content-story-' + stamp,
          status: 'ready',
        },
      }),
      sys.mediaAsset.create({
        data: {
          organizationId: orgA,
          uploadedBy: editorId,
          kind: 'video',
          storageKey: orgA + '/content-processing-' + stamp + '.mp4',
          originalName: 'processing.mp4',
          mime: 'video/mp4',
          sizeBytes: 1024n,
          sha256: 'content-processing-' + stamp,
          status: 'processing',
        },
      }),
    ]);

    const create = (type: 'video' | 'reel' | 'story', mediaIds: string[]) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/content',
        headers: authHeaders(editor),
        payload: {
          title: type + '-' + mediaIds.join('-'),
          content_type: type,
          body: type + ' body',
          media_ids: mediaIds,
        },
      });

    expect((await create('video', [video.id])).statusCode).toBe(201);
    expect((await create('reel', [video.id])).statusCode).toBe(201);
    expect((await create('story', [image.id])).statusCode).toBe(201);
    expect((await create('story', [video.id])).statusCode).toBe(201);

    const wrongKind = await create('reel', [image.id]);
    expect(wrongKind.statusCode).toBe(422);
    expect(wrongKind.json<{ error: { code: string } }>().error.code).toBe('VALIDATION');

    const wrongCount = await create('story', [image.id, video.id]);
    expect(wrongCount.statusCode).toBe(422);
    expect(wrongCount.json<{ error: { code: string } }>().error.code).toBe('VALIDATION');

    const notReady = await create('video', [processingVideo.id]);
    expect(notReady.statusCode).toBe(422);
    expect(notReady.json<{ error: { code: string } }>().error.code).toBe('VALIDATION');
  });

  it('manager tạo version của mình không được tự approve dù có grant', async () => {
    const manager = await login(managerEmail, 'content-a-' + stamp);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/content',
      headers: authHeaders(manager),
      payload: { title: 'Manager self', content_type: 'text', body: 'self' },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json<{ data: { id: string; currentVersion: { id: string } } }>();
    await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + body.data.id + '/submit',
      headers: authHeaders(manager),
    });
    const approve = await app.inject({
      method: 'POST',
      url: '/api/v1/content/' + body.data.id + '/approve',
      headers: authHeaders(manager),
      payload: { version_id: body.data.currentVersion.id },
    });
    expect(approve.statusCode).toBe(403);
    expect(approve.json<{ error: { code: string } }>().error.code).toBe('SELF_APPROVAL');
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
