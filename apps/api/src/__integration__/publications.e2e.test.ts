import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { publicationFingerprint, systemContext } from '@phobo/shared';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('publish-api-e2e-setup'));
const stamp = Date.now();
const password = 'PUBLISH-01-Strong-Password!';
const orgSlugA = 'publish-api-a-' + stamp;
const orgSlugB = 'publish-api-b-' + stamp;
const emailA = 'publish-api-a-' + stamp + '@test.local';
const emailB = 'publish-api-b-' + stamp + '@test.local';
const mediaEditorEmail = 'publish-api-media-editor-' + stamp + '@test.local';
let app: Awaited<ReturnType<typeof createApp>>;
let orgA = '';
let orgB = '';
let userA = '';
let userB = '';
let mediaEditorId = '';
let pageA = '';
let hiddenPage = '';
let contentItem = '';
let contentVersion = '';
let contentVariant = '';
let approval = '';
let publicationId = '';

beforeAll(async () => {
  app = await createApp();
  await app.init();
  const [organizationA, organizationB] = await Promise.all([
    sys.organization.create({ data: { name: 'Publish API A', slug: orgSlugA } }),
    sys.organization.create({ data: { name: 'Publish API B', slug: orgSlugB } }),
  ]);
  orgA = organizationA.id;
  orgB = organizationB.id;

  const [operatorA, operatorB, mediaEditor] = await Promise.all([
    sys.user.create({
      data: { email: emailA, passwordHash: await hashPassword(password), displayName: 'Publish Operator A' },
    }),
    sys.user.create({
      data: { email: emailB, passwordHash: await hashPassword(password), displayName: 'Publish Operator B' },
    }),
    sys.user.create({
      data: {
        email: mediaEditorEmail,
        passwordHash: await hashPassword(password),
        displayName: 'Publish Media Editor',
      },
    }),
  ]);
  userA = operatorA.id;
  userB = operatorB.id;
  mediaEditorId = mediaEditor.id;
  const [membershipA] = await Promise.all([
    sys.membership.create({
      data: { organizationId: orgA, userId: userA, role: 'operator', acceptedAt: new Date() },
    }),
    sys.membership.create({
      data: { organizationId: orgB, userId: userB, role: 'operator', acceptedAt: new Date() },
    }),
    sys.membership.create({
      data: { organizationId: orgA, userId: mediaEditorId, role: 'editor', acceptedAt: new Date() },
    }),
  ]);

  const connection = await sys.metaConnection.create({
    data: {
      organizationId: orgA,
      connectedByUserId: userA,
      providerUserId: 'publish-api-provider-' + stamp,
      providerAppId: 'test-app',
      userTokenEnc: 'enc:v1:test',
    },
  });
  const [allowed, hidden] = await Promise.all([
    sys.facebookPage.create({
      data: {
        organizationId: orgA,
        metaConnectionId: connection.id,
        providerPageId: 'publish-api-page-' + stamp,
        name: 'Publish API Page',
        pageTokenEnc: 'enc:v1:test',
        status: 'active',
        capabilities: { canPublish: true },
      },
    }),
    sys.facebookPage.create({
      data: {
        organizationId: orgA,
        metaConnectionId: connection.id,
        providerPageId: 'publish-api-hidden-' + stamp,
        name: 'Hidden Publish API Page',
        pageTokenEnc: 'enc:v1:test',
        status: 'active',
        capabilities: { canPublish: true },
      },
    }),
  ]);
  pageA = allowed.id;
  hiddenPage = hidden.id;
  await sys.pageGrant.create({
    data: {
      organizationId: orgA,
      membershipId: membershipA.id,
      facebookPageId: pageA,
      permissions: ['view', 'publish'],
      grantedBy: userA,
    },
  });

  const item = await sys.contentItem.create({
    data: {
      organizationId: orgA,
      title: 'Frozen publication content',
      contentType: 'text',
      status: 'draft',
      createdBy: userA,
    },
  });
  contentItem = item.id;
  const version = await sys.contentVersion.create({
    data: {
      organizationId: orgA,
      contentItemId: contentItem,
      versionNo: 1,
      body: '  Frozen   body  ',
      linkUrl: 'https://example.test/frozen',
      seedComments: ['seed one'],
      createdBy: userA,
    },
  });
  contentVersion = version.id;
  const variant = await sys.contentVariant.create({
    data: {
      organizationId: orgA,
      contentItemId: contentItem,
      facebookPageId: pageA,
      bodyOverride: 'Frozen body for Page A',
      mediaMode: 'inherit',
      createdBy: userA,
    },
  });
  contentVariant = variant.id;
  await sys.contentItem.update({
    where: { id: contentItem },
    data: { currentVersionId: contentVersion, status: 'approved' },
  });
  const approved = await sys.approval.create({
    data: {
      organizationId: orgA,
      contentItemId: contentItem,
      contentVersionId: contentVersion,
      decision: 'approved',
      decidedBy: userA,
    },
  });
  approval = approved.id;
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers([userA, userB, mediaEditorId]);
  await disconnectPrisma();
});

describe('PUBLISH-01 API', () => {
  it('frozen create + grants + transitions + attempts + cross-tenant', async () => {
    const auth = await login(emailA, orgSlugA);
    const scheduledAt = new Date(Date.now() + 120_000).toISOString();
    const idempotencyKey = randomUUID();
    const payload = {
      page_id: pageA,
      content_item_id: contentItem,
      scheduled_at: scheduledAt,
      timezone: 'Asia/Ho_Chi_Minh',
    };
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/publications',
      headers: { ...authHeaders(auth), 'idempotency-key': idempotencyKey },
      payload,
    });
    expect(first.statusCode).toBe(201);
    const created = first.json<{
      data: {
        id: string;
        status: string;
        fingerprint: string;
        contentVariantId: string | null;
        renderedPayload: { content_type: string; body: string; seed_comments: string[] };
      };
    }>().data;
    publicationId = created.id;
    expect(created).toMatchObject({
      status: 'scheduled',
      contentVariantId: contentVariant,
      renderedPayload: {
        content_type: 'text',
        body: 'Frozen body for Page A',
        seed_comments: ['seed one'],
      },
    });
    expect(created.fingerprint).toBe(
      publicationFingerprint({
        pageId: pageA,
        contentType: 'text',
        body: 'Frozen body for Page A',
        link: 'https://example.test/frozen',
      }),
    );

    const repeated = await app.inject({
      method: 'POST',
      url: '/api/v1/publications',
      headers: { ...authHeaders(auth), 'idempotency-key': idempotencyKey },
      payload,
    });
    expect(repeated.statusCode).toBe(201);
    expect(repeated.json<{ data: { id: string } }>().data.id).toBe(publicationId);
    const keyRow = await sys.idempotencyKey.findFirstOrThrow({
      where: { organizationId: orgA, scope: 'publication.create', key: idempotencyKey },
    });
    expect(keyRow.resourceId).toBe(publicationId);
    expect(keyRow.completedAt).toBeTruthy();
    expect(keyRow.expiresAt.getTime() - keyRow.createdAt.getTime()).toBeGreaterThanOrEqual(
      23 * 60 * 60 * 1000,
    );
    expect(keyRow.expiresAt.getTime() - keyRow.createdAt.getTime()).toBeLessThanOrEqual(25 * 60 * 60 * 1000);

    const changedRequest = await app.inject({
      method: 'POST',
      url: '/api/v1/publications',
      headers: { ...authHeaders(auth), 'idempotency-key': idempotencyKey },
      payload: { ...payload, scheduled_at: new Date(Date.now() + 300_000).toISOString() },
    });
    expect(changedRequest.statusCode).toBe(409);
    expect(changedRequest.json<{ error: { code: string } }>().error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await sys.publication.count({ where: { organizationId: orgA, id: publicationId } })).toBe(1);
    expect(
      await sys.domainEvent.count({
        where: { organizationId: orgA, aggregateId: publicationId, type: 'publication.scheduled' },
      }),
    ).toBe(1);
    expect(
      await sys.auditLog.count({
        where: { organizationId: orgA, targetId: publicationId, action: 'publication.create' },
      }),
    ).toBe(1);

    await sys.publication.create({
      data: {
        organizationId: orgA,
        contentItemId: contentItem,
        contentVersionId: contentVersion,
        approvalId: approval,
        facebookPageId: hiddenPage,
        scheduledAt: new Date(Date.now() + 180_000),
        renderedPayload: { content_type: 'text', body: 'hidden', link: null, media: [], seed_comments: [] },
        fingerprint: publicationFingerprint({ pageId: hiddenPage, contentType: 'text', body: 'hidden' }),
        createdBy: userA,
      },
    });
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/publications?limit=50',
      headers: { cookie: auth.cookies },
    });
    expect(list.statusCode).toBe(200);
    const rows = list.json<{ data: Array<{ facebookPageId: string }> }>().data;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.facebookPageId === pageA)).toBe(true);

    const pause = await mutate(auth, publicationId, 'pause');
    expect(pause.statusCode).toBe(201);
    expect(pause.json<{ data: { pausedAt: string | null } }>().data.pausedAt).toBeTruthy();

    const resume = await mutate(auth, publicationId, 'resume');
    expect(resume.statusCode).toBe(201);
    expect(resume.json<{ data: { pausedAt: string | null } }>().data.pausedAt).toBeNull();

    const rescheduled = await app.inject({
      method: 'POST',
      url: '/api/v1/publications/' + publicationId + '/reschedule',
      headers: authHeaders(auth),
      payload: { scheduled_at: new Date(Date.now() + 180_000).toISOString() },
    });
    expect(rescheduled.statusCode).toBe(201);
    const generationAfterReschedule = rescheduled.json<{ data: { generation: number } }>().data.generation;
    expect(generationAfterReschedule).toBe(2);

    await sys.publication.update({ where: { id: publicationId }, data: { status: 'failed_retryable' } });
    const retry = await mutate(auth, publicationId, 'retry');
    expect(retry.statusCode).toBe(201);
    expect(retry.json<{ data: { status: string; generation: number } }>().data).toMatchObject({
      status: 'scheduled',
      generation: 3,
    });

    await sys.publication.update({
      where: { id: publicationId },
      data: { status: 'needs_review', needsReviewReason: 'ambiguous' },
    });
    const retryAnyway = await mutate(auth, publicationId, 'retry-anyway');
    expect(retryAnyway.statusCode).toBe(201);
    expect(
      retryAnyway.json<{ data: { status: string; generation: number }; warning: string }>().warning,
    ).toBe('MAY_DUPLICATE');

    await sys.publication.update({ where: { id: publicationId }, data: { status: 'unknown' } });
    const invalidCancel = await mutate(auth, publicationId, 'cancel');
    expect(invalidCancel.statusCode).toBe(409);
    expect(
      invalidCancel.json<{ error: { code: string; details: { from: string; allowed: string[] } } }>().error,
    ).toMatchObject({
      code: 'INVALID_TRANSITION',
      details: { from: 'unknown', allowed: ['scheduled', 'failed_retryable', 'needs_review'] },
    });

    await sys.publication.update({ where: { id: publicationId }, data: { status: 'scheduled' } });
    await sys.publicationAttempt.create({
      data: {
        organizationId: orgA,
        publicationId,
        attemptNo: 1,
        generation: 1,
        outcome: 'not_sent',
        requestSummary: { kind: 'text', bodyLength: 16 },
        responseSummary: { status: 429 },
      },
    });
    const attempts = await app.inject({
      method: 'GET',
      url: '/api/v1/publications/' + publicationId + '/attempts',
      headers: { cookie: auth.cookies },
    });
    expect(attempts.statusCode).toBe(200);
    expect(attempts.json<{ data: Array<{ attemptNo: number; outcome: string }> }>().data).toMatchObject([
      { attemptNo: 1, outcome: 'not_sent' },
    ]);

    const authB = await login(emailB, orgSlugB);
    const cross = await app.inject({
      method: 'GET',
      url: '/api/v1/publications/' + publicationId,
      headers: { cookie: authB.cookies },
    });
    expect(cross.statusCode).toBe(404);
  });

  it('rejects empty bodyOverride and invalid linkOverride when freezing a publication', async () => {
    const auth = await login(emailA, orgSlugA);
    const create = async () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/publications',
        headers: { ...authHeaders(auth), 'idempotency-key': randomUUID() },
        payload: {
          page_id: pageA,
          content_item_id: contentItem,
          scheduled_at: new Date(Date.now() + 240_000).toISOString(),
          timezone: 'Asia/Ho_Chi_Minh',
        },
      });

    await sys.contentVariant.update({
      where: { id: contentVariant },
      data: { bodyOverride: '   ', linkOverride: null },
    });
    const emptyBody = await create();
    expect(emptyBody.statusCode).toBe(422);
    expect(
      emptyBody.json<{ error: { code: string; details: { fields: Array<{ field: string }> } } }>().error,
    ).toMatchObject({
      code: 'VALIDATION',
      details: { fields: [{ field: 'body_override' }] },
    });

    await sys.contentVariant.update({
      where: { id: contentVariant },
      data: { bodyOverride: 'Valid body', linkOverride: 'ftp://example.test/not-http' },
    });
    const badLink = await create();
    expect(badLink.statusCode).toBe(422);
    expect(
      badLink.json<{ error: { code: string; details: { fields: Array<{ field: string }> } } }>().error,
    ).toMatchObject({
      code: 'VALIDATION',
      details: { fields: [{ field: 'link_override' }] },
    });

    await sys.contentVariant.update({
      where: { id: contentVariant },
      data: { bodyOverride: 'Frozen body for Page A', linkOverride: null },
    });
  });

  it('freeze video/story, chặn reel quá 90s/link và trả provider_processing', async () => {
    const auth = await login(emailA, orgSlugA);
    const [video, longVideo, storyImage, processingVideo] = await Promise.all([
      sys.mediaAsset.create({
        data: {
          organizationId: orgA,
          uploadedBy: userA,
          kind: 'video',
          storageKey: orgA + '/publish-video-' + stamp + '.mp4',
          originalName: 'publish-video.mp4',
          mime: 'video/mp4',
          sizeBytes: 2048n,
          sha256: 'publish-video-' + stamp,
          durationMs: 60_000,
          probe: { format: 'mp4', codec: 'h264' },
          status: 'ready',
        },
      }),
      sys.mediaAsset.create({
        data: {
          organizationId: orgA,
          uploadedBy: userA,
          kind: 'video',
          storageKey: orgA + '/publish-long-reel-' + stamp + '.mp4',
          originalName: 'long-reel.mp4',
          mime: 'video/mp4',
          sizeBytes: 4096n,
          sha256: 'publish-long-reel-' + stamp,
          durationMs: 120_000,
          probe: { format: 'mp4', codec: 'h264' },
          status: 'ready',
        },
      }),
      sys.mediaAsset.create({
        data: {
          organizationId: orgA,
          uploadedBy: userA,
          kind: 'image',
          storageKey: orgA + '/publish-story-' + stamp + '.png',
          originalName: 'story.png',
          mime: 'image/png',
          sizeBytes: 512n,
          sha256: 'publish-story-' + stamp,
          status: 'ready',
        },
      }),
      sys.mediaAsset.create({
        data: {
          organizationId: orgA,
          uploadedBy: userA,
          kind: 'video',
          storageKey: orgA + '/publish-processing-' + stamp + '.mp4',
          originalName: 'processing.mp4',
          mime: 'video/mp4',
          sizeBytes: 1024n,
          sha256: 'publish-processing-' + stamp,
          status: 'processing',
        },
      }),
    ]);

    const videoContent = await createApprovedMediaContent('video', video.id);
    const storyContent = await createApprovedMediaContent('story', storyImage.id);
    const longReelContent = await createApprovedMediaContent('reel', longVideo.id);
    const linkedVideoContent = await createApprovedMediaContent(
      'video',
      video.id,
      'https://example.test/not-supported-for-video',
    );
    const processingContent = await createApprovedMediaContent('video', processingVideo.id);

    const create = (contentItemId: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/publications',
        headers: { ...authHeaders(auth), 'idempotency-key': randomUUID() },
        payload: {
          page_id: pageA,
          content_item_id: contentItemId,
          scheduled_at: new Date(Date.now() + 240_000).toISOString(),
          timezone: 'Asia/Ho_Chi_Minh',
        },
      });

    const videoCreate = await create(videoContent);
    expect(videoCreate.statusCode).toBe(201);
    const videoPublication = videoCreate.json<{
      data: {
        id: string;
        renderedPayload: {
          content_type: string;
          media: Array<{ media_id: string; storage_key: string; sha256: string }>;
        };
      };
    }>().data;
    expect(videoPublication.renderedPayload).toMatchObject({
      content_type: 'video',
      media: [
        {
          media_id: video.id,
          storage_key: video.storageKey,
          sha256: video.sha256,
        },
      ],
    });
    expect(Object.keys(videoPublication.renderedPayload.media[0]!).sort()).toEqual([
      'media_id',
      'sha256',
      'storage_key',
    ]);

    const storyCreate = await create(storyContent);
    expect(storyCreate.statusCode).toBe(201);
    expect(
      storyCreate.json<{ data: { renderedPayload: { content_type: string } } }>().data.renderedPayload
        .content_type,
    ).toBe('story');

    const longReel = await create(longReelContent);
    expect(longReel.statusCode).toBe(422);
    expect(
      longReel.json<{ error: { code: string; details: { fields: Array<{ field: string }> } } }>().error,
    ).toMatchObject({ code: 'VALIDATION', details: { fields: [{ field: 'media' }] } });

    const linkedVideo = await create(linkedVideoContent);
    expect(linkedVideo.statusCode).toBe(422);
    expect(
      linkedVideo.json<{ error: { code: string; details: { fields: Array<{ field: string }> } } }>().error,
    ).toMatchObject({ code: 'VALIDATION', details: { fields: [{ field: 'link' }] } });

    const processing = await create(processingContent);
    expect(processing.statusCode).toBe(422);
    expect(
      processing.json<{ error: { code: string; details: { fields: Array<{ field: string }> } } }>().error,
    ).toMatchObject({ code: 'VALIDATION', details: { fields: [{ field: 'media' }] } });

    await sys.publication.update({
      where: { id: videoPublication.id },
      data: { status: 'published', providerPostId: 'video-' + stamp, providerPermalink: null },
    });
    const processingDetail = await app.inject({
      method: 'GET',
      url: '/api/v1/publications/' + videoPublication.id,
      headers: { cookie: auth.cookies },
    });
    expect(processingDetail.statusCode).toBe(200);
    expect(processingDetail.json<{ data: { provider_processing: boolean } }>().data.provider_processing).toBe(
      true,
    );

    await sys.publication.update({
      where: { id: videoPublication.id },
      data: { providerPermalink: 'https://facebook.test/posts/video-' + stamp },
    });
    const readyDetail = await app.inject({
      method: 'GET',
      url: '/api/v1/publications/' + videoPublication.id,
      headers: { cookie: auth.cookies },
    });
    expect(readyDetail.statusCode).toBe(200);
    expect(readyDetail.json<{ data: { provider_processing: boolean } }>().data.provider_processing).toBe(
      false,
    );
  });

  it('DELETE media trả MEDIA_IN_USE khi content version còn tham chiếu', async () => {
    const auth = await login(mediaEditorEmail, orgSlugA);
    const media = await sys.mediaAsset.create({
      data: {
        organizationId: orgA,
        uploadedBy: mediaEditorId,
        kind: 'image',
        storageKey: `${orgA}/2026/11/referenced-${stamp}.png`,
        originalName: 'referenced.png',
        mime: 'image/png',
        sizeBytes: 123n,
        sha256: 'a'.repeat(64),
        status: 'ready',
      },
    });
    await sys.contentVersionMedia.create({
      data: {
        organizationId: orgA,
        contentVersionId: contentVersion,
        mediaAssetId: media.id,
        sortOrder: 0,
      },
    });

    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/v1/media/' + media.id,
      headers: authHeaders(auth),
    });
    expect(deleted.statusCode).toBe(409);
    expect(deleted.json<{ error: { code: string } }>().error.code).toBe('MEDIA_IN_USE');
    expect((await sys.mediaAsset.findUniqueOrThrow({ where: { id: media.id } })).deletedAt).toBeNull();
  });
});

async function createApprovedMediaContent(
  contentType: 'video' | 'reel' | 'story',
  mediaAssetId: string,
  linkUrl: string | null = null,
): Promise<string> {
  const item = await sys.contentItem.create({
    data: {
      organizationId: orgA,
      title: contentType + '-' + mediaAssetId,
      contentType,
      status: 'draft',
      createdBy: userA,
    },
  });
  const version = await sys.contentVersion.create({
    data: {
      organizationId: orgA,
      contentItemId: item.id,
      versionNo: 1,
      body: contentType + ' body',
      linkUrl,
      createdBy: userA,
    },
  });
  await sys.contentVersionMedia.create({
    data: {
      organizationId: orgA,
      contentVersionId: version.id,
      mediaAssetId,
      sortOrder: 0,
    },
  });
  await sys.contentItem.update({
    where: { id: item.id },
    data: { currentVersionId: version.id, status: 'approved' },
  });
  await sys.approval.create({
    data: {
      organizationId: orgA,
      contentItemId: item.id,
      contentVersionId: version.id,
      decision: 'approved',
      decidedBy: userA,
    },
  });
  return item.id;
}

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

function mutate(auth: { cookies: string; csrf: string }, id: string, action: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/publications/' + id + '/' + action,
    headers: authHeaders(auth),
  });
}

function cookieHeader(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((value) => value.split(';', 1)[0]).join('; ');
}
