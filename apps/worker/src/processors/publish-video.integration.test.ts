/* eslint-disable no-restricted-imports -- integration fixture setup needs direct DB test helpers */
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FacebookPageRepository,
  MetaConnectionRepository,
  PublicationRepository,
  createSystemClient,
  disconnectPrisma,
} from '@phobo/database';
import {
  createTestOrgs,
  createTestUser,
  deleteTestUsers,
  tenantCtx,
  type TestOrgs,
} from '@phobo/database/testing';
import { type FrozenPayload, type PublishHooks } from '@phobo/meta-adapter';
import { FakeMetaAdapter } from '@phobo/meta-adapter/testing';
import { publicationFingerprint, systemContext } from '@phobo/shared';
import { processPublish } from './publish.js';
import { processReconcile } from './reconcile.js';
import type { ProcessorContext } from './registry.js';

const sys = createSystemClient(systemContext('publish-video-integration'));
const logger = pino({ level: 'silent' });
const stamp = Date.now();
let orgs: TestOrgs;
let orgId = '';
let userId = '';
let pageId = '';
let providerPageId = '';

beforeAll(async () => {
  orgs = await createTestOrgs(1, 'publish-video');
  orgId = orgs.ids[0]!;
  const user = await createTestUser('publish-video-' + stamp);
  userId = user.id;
  const connection = await sys.metaConnection.create({
    data: {
      organizationId: orgId,
      connectedByUserId: userId,
      providerUserId: 'publish-video-user-' + stamp,
      providerAppId: 'app',
      userTokenEnc: 'enc:v1:test',
    },
  });
  providerPageId = 'publish-video-page-' + stamp;
  const page = await sys.facebookPage.create({
    data: {
      organizationId: orgId,
      metaConnectionId: connection.id,
      providerPageId,
      name: 'Publish Video Integration',
      pageTokenEnc: 'enc:v1:test',
      capabilities: { canPublish: true, canManageEngagement: true },
    },
  });
  pageId = page.id;
});

afterAll(async () => {
  await orgs.cleanup();
  await deleteTestUsers([userId]);
  await disconnectPrisma();
});

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('PUBLISH-02 worker DB integration', () => {
  it('publishes streamed video with chunk heartbeats, real attempt and permalink reconcile jobs', async () => {
    const bytes = Buffer.alloc(9, 7);
    const publication = await createVideoPublication(bytes, 'video');
    const adapter = fakeAdapter(3);
    const touch = vi.spyOn(PublicationRepository.prototype, 'touch');
    const ctx = context(adapter, bytes);

    await processPublish(publishJob(publication.id, 1), ctx);

    const saved = await sys.publication.findUniqueOrThrow({ where: { id: publication.id } });
    const attempts = await sys.publicationAttempt.findMany({ where: { publicationId: publication.id } });
    const reconcile = await sys.jobOutbox.findMany({
      where: { organizationId: orgId, kind: 'reconcile', aggregateId: publication.id },
      orderBy: { generation: 'asc' },
    });
    expect(saved.status).toBe('published');
    expect(saved.providerPostId).not.toBeNull();
    expect(saved.providerPermalink).toBeNull();
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ outcome: 'ok' });
    expect(attempts[0]!.requestSummary).toMatchObject({ type: 'video', file_size: bytes.length, chunks: 3 });
    expect(adapter.uploads.at(-1)).toMatchObject({ type: 'video', chunks: 3 });
    expect(touch).toHaveBeenCalledTimes(3);
    expect(reconcile).toHaveLength(1);
    expect(reconcile[0]).toMatchObject({ generation: 11 });
    expect(ctx.storage.get).not.toHaveBeenCalled();
    expect(ctx.storage.streamGet).toHaveBeenCalledTimes(1);

    adapter.setPostStatus(saved.providerPostId!, { permalink: null, videoStatus: 'processing' });
    await processReconcile(reconcileJob(publication.id, 11), ctx);
    await processReconcile(reconcileJob(publication.id, 12), ctx);
    adapter.setPostStatus(saved.providerPostId!, {
      permalink: 'https://facebook.test/video/' + publication.id,
      videoStatus: 'ready',
    });
    await processReconcile(reconcileJob(publication.id, 13), ctx);

    const resolved = await sys.publication.findUniqueOrThrow({ where: { id: publication.id } });
    const generations = await sys.jobOutbox.findMany({
      where: { organizationId: orgId, kind: 'reconcile', aggregateId: publication.id },
      orderBy: { generation: 'asc' },
    });
    expect(resolved.status).toBe('published');
    expect(resolved.providerPermalink).toBe('https://facebook.test/video/' + publication.id);
    expect(generations.map((row) => row.generation)).toEqual([11, 12, 13]);
    expect(adapter.callCount('getPostPermalink')).toBe(3);
  });

  it('NOT_SENT is retryable while SENT_UNKNOWN reconciles non-text to needs_review without republish', async () => {
    const bytes = Buffer.from('retry-video');

    const retryable = await createVideoPublication(bytes, 'video');
    const notSent = fakeAdapter(2);
    notSent.failNext('publish', 'NOT_SENT');
    await processPublish(publishJob(retryable.id, 1), context(notSent, bytes));
    const retryableSaved = await sys.publication.findUniqueOrThrow({ where: { id: retryable.id } });
    expect(retryableSaved).toMatchObject({ status: 'failed_retryable', generation: 2, attemptsCount: 1 });
    expect(
      await sys.jobOutbox.count({
        where: { organizationId: orgId, kind: 'publish', aggregateId: retryable.id, generation: 2 },
      }),
    ).toBe(1);

    const uncertain = await createVideoPublication(bytes, 'video');
    const sentUnknown = fakeAdapter(2);
    sentUnknown.failNext('publish', 'SENT_UNKNOWN');
    const uncertainCtx = context(sentUnknown, bytes);
    await processPublish(publishJob(uncertain.id, 1), uncertainCtx);
    expect((await sys.publication.findUniqueOrThrow({ where: { id: uncertain.id } })).status).toBe('unknown');
    expect(sentUnknown.callCount('publish')).toBe(1);

    await processReconcile(reconcileJob(uncertain.id, 1), uncertainCtx);
    const reviewed = await sys.publication.findUniqueOrThrow({ where: { id: uncertain.id } });
    expect(reviewed).toMatchObject({ status: 'needs_review', needsReviewReason: 'UNVERIFIABLE_FINGERPRINT' });
    expect(sentUnknown.callCount('publish')).toBe(1);
  });

  it('provider processing error emits review event but keeps publication published', async () => {
    const bytes = Buffer.from('provider-processing-error');
    const publication = await createVideoPublication(bytes, 'reel');
    const adapter = fakeAdapter(2);
    const ctx = context(adapter, bytes);
    await processPublish(publishJob(publication.id, 1), ctx);
    const published = await sys.publication.findUniqueOrThrow({ where: { id: publication.id } });
    adapter.setPostStatus(published.providerPostId!, { permalink: null, videoStatus: 'error' });

    await processReconcile(reconcileJob(publication.id, 11), ctx);

    const saved = await sys.publication.findUniqueOrThrow({ where: { id: publication.id } });
    const event = await sys.domainEvent.findFirst({
      where: {
        organizationId: orgId,
        aggregateId: publication.id,
        type: 'publication.needs_review',
      },
      orderBy: { occurredAt: 'desc' },
    });
    expect(saved).toMatchObject({ status: 'published', needsReviewReason: 'PROVIDER_PROCESSING_FAILED' });
    expect(event?.payload).toMatchObject({ reason: 'PROVIDER_PROCESSING_FAILED' });
  });
});

async function createVideoPublication(bytes: Buffer, contentType: 'video' | 'reel' | 'story') {
  const hash = createHash('sha256').update(bytes).digest('hex');
  const item = await sys.contentItem.create({
    data: {
      organizationId: orgId,
      title: 'PUBLISH-02 ' + randomUUID(),
      contentType,
      createdBy: userId,
    },
  });
  const version = await sys.contentVersion.create({
    data: {
      organizationId: orgId,
      contentItemId: item.id,
      versionNo: 1,
      body: 'video caption',
      createdBy: userId,
    },
  });
  const approval = await sys.approval.create({
    data: {
      organizationId: orgId,
      contentItemId: item.id,
      contentVersionId: version.id,
      decision: 'approved',
      decidedBy: userId,
    },
  });
  const publication = await new PublicationRepository(tenantCtx(orgId)).createFrozen({
    contentItemId: item.id,
    contentVersionId: version.id,
    approvalId: approval.id,
    facebookPageId: pageId,
    scheduledAt: new Date(Date.now() - 1_000),
    renderedPayload: {
      content_type: contentType,
      body: 'video caption',
      media: [
        { media_id: randomUUID(), storage_key: `org/${publicationSuffix(contentType)}.mp4`, sha256: hash },
      ],
      seed_comments: [],
    },
    fingerprint: publicationFingerprint({
      pageId,
      contentType,
      body: 'video caption',
      media: [{ sha256: hash }],
    }),
    createdBy: userId,
  });
  await new PublicationRepository(tenantCtx(orgId)).transition(publication.id, ['scheduled'], 'queued');
  return publication;
}

function context(adapter: FakeMetaAdapter, bytes: Buffer): ProcessorContext {
  return {
    adapter,
    storage: {
      get: vi.fn(async () => bytes),
      streamGet: vi.fn(async () => Readable.from([bytes.subarray(0, 2), bytes.subarray(2)])),
    },
    secrets: { reveal: vi.fn(async () => 'plain-token') },
    tenant: (organizationId: string) => ({
      pages: new FacebookPageRepository(tenantCtx(organizationId)),
      metaConnections: new MetaConnectionRepository(tenantCtx(organizationId)),
    }),
    logger,
    systemDb: {},
    events: {},
  } as unknown as ProcessorContext;
}

function fakeAdapter(chunks: number): FakeMetaAdapter {
  class ChunkingFakeAdapter extends FakeMetaAdapter {
    override async publish(
      pageToken: string,
      providerPage: string,
      payload: FrozenPayload,
      signal?: AbortSignal,
      hooks?: PublishHooks,
    ): Promise<{ providerPostId: string; permalink?: string }> {
      if (payload.type === 'video' || payload.type === 'reel' || payload.type === 'story') {
        const wrapped: PublishHooks = {
          beforeMediaUpload: async ({ storageKey }) => {
            for (let index = 0; index < chunks; index += 1) {
              await hooks?.beforeMediaUpload?.({ storageKey, index, total: chunks });
            }
          },
        };
        const result = await super.publish(pageToken, providerPage, payload, signal, wrapped);
        const upload = this.uploads.at(-1);
        if (upload) upload.chunks = chunks;
        return result;
      }
      return super.publish(pageToken, providerPage, payload, signal, hooks);
    }
  }
  const adapter = new ChunkingFakeAdapter({ now: () => new Date() });
  adapter.addPage({
    id: providerPageId,
    name: 'Publish Video Integration',
    pageToken: 'plain-token',
    capabilities: { canPublish: true, canManageEngagement: true },
  });
  return adapter;
}

function publishJob(publicationId: string, generation: number) {
  return {
    outboxId: `publish:${publicationId}:${generation}`,
    organizationId: orgId,
    kind: 'publish' as const,
    aggregateId: publicationId,
    generation,
    payload: {},
  };
}

function reconcileJob(publicationId: string, generation: number) {
  return {
    outboxId: `reconcile:${publicationId}:${generation}`,
    organizationId: orgId,
    kind: 'reconcile' as const,
    aggregateId: publicationId,
    generation,
    payload: {},
  };
}

function publicationSuffix(contentType: string): string {
  return contentType + '-' + randomUUID();
}
