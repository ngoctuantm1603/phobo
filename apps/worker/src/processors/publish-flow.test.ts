import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FrozenPayload, type PublishHooks } from '@phobo/meta-adapter';
import { FakeMetaAdapter } from '@phobo/meta-adapter/testing';
import { publicationFingerprint } from '@phobo/shared';
import { processPublish } from './publish.js';
import { processReconcile } from './reconcile.js';
import { isProcessingStale } from '../scheduler/processing-recovery.js';
import type { ProcessorContext } from './registry.js';

interface TestPublication {
  id: string;
  organizationId: string;
  facebookPageId: string;
  status: string;
  generation: number;
  attemptsCount: number;
  nextRetryAt: Date | null;
  scheduledAt: Date;
  renderedPayload: Record<string, unknown>;
  fingerprint: string;
  providerPostId: string | null;
  providerPermalink: string | null;
  publishedAt: Date | null;
  lastErrorClass: string | null;
  lastErrorMessage: string | null;
  needsReviewReason: string | null;
  updatedAt: Date;
  campaignId: string | null;
}

interface TestPage {
  id: string;
  status: string;
  providerPageId: string;
  pageTokenEnc: string;
  metaConnectionId: string;
  capabilities: { canPublish: boolean; canManageEngagement: boolean };
}

interface TestSeedComment {
  id: string;
  publicationId: string;
  sortOrder: number;
  body: string;
  status: string;
  providerCommentId: string | null;
  error: string | null;
}

const memory = vi.hoisted(() => ({
  publication: null as TestPublication | null,
  page: null as TestPage | null,
  connectionStatus: 'active',
  attempts: [] as Array<Record<string, unknown>>,
  outbox: [] as Array<Record<string, unknown>>,
  events: [] as Array<Record<string, unknown>>,
  comments: [] as TestSeedComment[],
  failSeedPostedTransitionOnce: false,
  touchTimes: [] as Date[],
  touchAdvanceMs: 0,
}));

vi.mock('@phobo/database', () => {
  class PublicationRepository {
    async findById(id: string) {
      return memory.publication?.id === id ? { ...memory.publication } : null;
    }
    async transition(id: string, from: string[], to: string, patch: Record<string, unknown> = {}) {
      if (!memory.publication || memory.publication.id !== id || !from.includes(memory.publication.status)) {
        return false;
      }
      Object.assign(memory.publication, patch, { status: to });
      memory.publication.updatedAt = new Date();
      return true;
    }
    async touch(id: string) {
      if (!memory.publication || memory.publication.id !== id || memory.publication.status !== 'processing') {
        return false;
      }
      const touchedAt = new Date();
      memory.publication.updatedAt = touchedAt;
      memory.touchTimes.push(touchedAt);
      if (memory.touchAdvanceMs > 0) vi.setSystemTime(Date.now() + memory.touchAdvanceMs);
      return true;
    }
    async transitionStaleProcessing(
      id: string,
      staleBefore: Date,
      to: string,
      patch: Record<string, unknown> = {},
    ) {
      if (
        !memory.publication ||
        memory.publication.id !== id ||
        memory.publication.status !== 'processing' ||
        memory.publication.updatedAt.getTime() > staleBefore.getTime()
      ) {
        return false;
      }
      Object.assign(memory.publication, patch, { status: to, updatedAt: new Date() });
      return true;
    }
  }
  class PublicationAttemptRepository {
    async append(input: Record<string, unknown>) {
      const row = { id: `attempt-${memory.attempts.length + 1}`, ...input };
      memory.attempts.push(row);
      return row;
    }
  }
  class JobOutboxRepository {
    async enqueue(input: Record<string, unknown>) {
      const row = { id: `outbox-${memory.outbox.length + 1}`, ...input };
      memory.outbox.push(row);
      return row;
    }
  }
  class DomainEventRepository {
    async append(input: Record<string, unknown>) {
      const row = { id: `event-${memory.events.length + 1}`, ...input };
      memory.events.push(row);
      return row;
    }
  }
  class FacebookPageRepository {
    async findById(id: string) {
      return memory.page?.id === id ? memory.page : null;
    }
    async update(_id: string, input: Record<string, unknown>) {
      Object.assign(memory.page!, input);
      return memory.page;
    }
  }
  class MetaConnectionRepository {
    async findById(_id: string) {
      return { status: memory.connectionStatus, lastError: null };
    }
    async transitionStatus(_id: string, from: string[], to: string) {
      if (!from.includes(memory.connectionStatus)) return false;
      memory.connectionStatus = to;
      return true;
    }
  }
  class SeedCommentRepository {
    async list(publicationId: string) {
      return memory.comments.filter((comment) => comment.publicationId === publicationId);
    }
    async create(input: { publicationId: string; sortOrder: number; body: string }) {
      if (
        memory.comments.some(
          (comment) => comment.publicationId === input.publicationId && comment.sortOrder === input.sortOrder,
        )
      ) {
        throw new Error('duplicate seed comment');
      }
      const row = {
        id: `seed-${memory.comments.length + 1}`,
        status: 'pending',
        providerCommentId: null,
        error: null,
        ...input,
      };
      memory.comments.push(row);
      return row;
    }
    async transition(id: string, from: string, to: string, patch: Record<string, unknown> = {}) {
      const row = memory.comments.find((comment) => comment.id === id && comment.status === from);
      if (!row) return false;
      if (from === 'failed' && to === 'posted' && memory.failSeedPostedTransitionOnce) {
        memory.failSeedPostedTransitionOnce = false;
        throw new Error('simulated DB write failure after provider comment');
      }
      Object.assign(row, patch, { status: to });
      return true;
    }
  }
  return {
    completeCampaignIfReady: vi.fn(async () => false),
    PublicationRepository,
    PublicationAttemptRepository,
    JobOutboxRepository,
    DomainEventRepository,
    FacebookPageRepository,
    MetaConnectionRepository,
    SeedCommentRepository,
    withTenantTx: async (_ctx: unknown, fn: (tx: object) => Promise<unknown>) => fn({}),
  };
});

const NOW = new Date('2026-11-06T00:00:00.000Z');
const ORGANIZATION_ID = '11111111-1111-4111-8111-111111111111';
const PUBLICATION_ID = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  memory.attempts.length = 0;
  memory.outbox.length = 0;
  memory.events.length = 0;
  memory.comments.length = 0;
  memory.connectionStatus = 'active';
  memory.failSeedPostedTransitionOnce = false;
  memory.touchTimes.length = 0;
  memory.touchAdvanceMs = 0;
  memory.page = {
    id: '33333333-3333-4333-8333-333333333333',
    status: 'active',
    providerPageId: 'provider-page',
    pageTokenEnc: 'sealed-token',
    metaConnectionId: '44444444-4444-4444-8444-444444444444',
    capabilities: { canPublish: true, canManageEngagement: true },
  };
  memory.publication = publication({ seed_comments: [] });
});

afterEach(() => vi.useRealTimers());

describe('PUBLISH-01 processor acceptance', () => {
  it('publishes once, posts seed comments, and a duplicate completed job never republishes', async () => {
    memory.publication = publication({ seed_comments: ['first comment'] });
    const adapter = adapterWithPage();
    const ctx = processorContext(adapter);
    const job = publishJob(1);

    await processPublish(job, ctx);

    expect(memory.publication!.status).toBe('published');
    expect(memory.publication!.providerPostId).toBe('provider-page_1');
    expect(memory.attempts).toHaveLength(1);
    expect(memory.attempts[0]!.outcome).toBe('ok');
    expect(memory.comments).toMatchObject([{ sortOrder: 0, status: 'posted' }]);
    expect(adapter.callCount('publish')).toBe(1);
    expect(adapter.callCount('createComment')).toBe(1);

    await processPublish(job, ctx);

    expect(adapter.callCount('publish')).toBe(1);
    expect(adapter.callCount('createComment')).toBe(1);
    expect(memory.comments).toHaveLength(1);
  });

  it('retries NOT_SENT with a new generation and becomes permanent after five failed attempts', async () => {
    const adapter = adapterWithPage();
    const ctx = processorContext(adapter);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      adapter.failNext('publish', 'NOT_SENT');
      await processPublish(publishJob(memory.publication!.generation), ctx);
      if (attempt < 5) {
        expect(memory.publication!.status).toBe('failed_retryable');
        expect(memory.publication!.generation).toBe(attempt + 1);
        if (attempt === 1) {
          expect(memory.publication!.nextRetryAt).toEqual(new Date(NOW.getTime() + 60_000));
          expect(memory.outbox.at(-1)).toMatchObject({ kind: 'publish', generation: 2 });
        }
        memory.publication!.nextRetryAt = new Date(NOW.getTime() - 1);
      }
    }

    expect(memory.publication!.status).toBe('failed_permanent');
    expect(memory.publication!.attemptsCount).toBe(5);
    expect(memory.attempts.map((attempt) => attempt.outcome)).toEqual([
      'not_sent',
      'not_sent',
      'not_sent',
      'not_sent',
      'not_sent',
    ]);
    expect(memory.outbox.filter((row) => row.kind === 'publish')).toHaveLength(4);
  });

  it('reconciles SENT_UNKNOWN to the provider post without calling publish a second time', async () => {
    const body = 'Already sent';
    memory.publication = publication({ body, seed_comments: [] });
    memory.publication!.fingerprint = publicationFingerprint({
      pageId: memory.publication!.facebookPageId,
      contentType: 'text',
      body,
    });
    const adapter = adapterWithPage([
      {
        id: 'provider-page_recovered',
        message: body,
        createdTime: NOW.toISOString(),
        permalinkUrl: 'https://facebook.test/provider-page_recovered',
        attachments: [],
      },
    ]);
    adapter.failNext('publish', 'SENT_UNKNOWN');
    const ctx = processorContext(adapter);

    await processPublish(publishJob(1), ctx);
    expect(memory.publication!.status).toBe('unknown');
    expect(memory.outbox.at(-1)).toMatchObject({ kind: 'reconcile', generation: 1 });
    expect(adapter.callCount('publish')).toBe(1);

    await processPublish(publishJob(1), ctx);
    expect(adapter.callCount('publish')).toBe(1);

    await processReconcile(reconcileJob(1), ctx);
    expect(memory.publication!.status).toBe('published');
    expect(memory.publication!.providerPostId).toBe('provider-page_recovered');
    expect(adapter.callCount('publish')).toBe(1);
    expect(adapter.callCount('listPublishedPosts')).toBe(1);
  });

  it('marks code 190 page disconnected, connection reconnect once, and emits no processing-start event', async () => {
    const adapter = adapterWithPage();
    adapter.failNext('publish', 'PERMISSION', undefined, 190);

    await processPublish(publishJob(1), processorContext(adapter));

    expect(memory.publication!.status).toBe('failed_permanent');
    expect(memory.page!.status).toBe('disconnected');
    expect(memory.connectionStatus).toBe('needs_reconnect');
    expect(memory.events.map((event) => event.type)).toEqual([
      'publication.failed',
      'connection.needs_reconnect',
    ]);
    expect(memory.attempts[0]).toMatchObject({ outcome: 'permission', providerErrorCode: '190' });

    memory.publication = publication({ seed_comments: [] });
    memory.page!.status = 'active';
    adapter.failNext('publish', 'PERMISSION');
    await processPublish(publishJob(1), processorContext(adapter));
    expect(memory.page!.status).toBe('limited');
    expect(memory.events.filter((event) => event.type === 'connection.needs_reconnect')).toHaveLength(1);
  });

  it('moves NOT_SENT seed comments back to pending so a published replay can resume them', async () => {
    memory.publication = publication({ seed_comments: ['retry comment'] });
    const adapter = adapterWithPage();
    adapter.failNext('createComment', 'NOT_SENT');
    const ctx = processorContext(adapter);

    await processPublish(publishJob(1), ctx);
    expect(memory.publication!.status).toBe('published');
    expect(memory.comments).toMatchObject([{ status: 'pending', error: 'NOT_SENT' }]);
    expect(adapter.callCount('createComment')).toBe(1);

    await processPublish(publishJob(1), ctx);
    expect(memory.comments).toMatchObject([{ status: 'posted', error: null }]);
    expect(adapter.callCount('createComment')).toBe(2);
  });

  it('sends non-text reconcile straight to needs_review without calling Meta or retrying', async () => {
    memory.publication = publication({ content_type: 'photo', media: [] });
    memory.publication!.status = 'unknown';
    const adapter = adapterWithPage();

    await processReconcile(reconcileJob(1), processorContext(adapter));

    expect(memory.publication!.status).toBe('needs_review');
    expect(memory.publication!.needsReviewReason).toBe('UNVERIFIABLE_FINGERPRINT');
    expect(adapter.callCount('listPublishedPosts')).toBe(0);
    expect(memory.outbox).toHaveLength(0);
    expect(memory.events.at(-1)).toMatchObject({
      type: 'publication.needs_review',
      payload: { reason: 'UNVERIFIABLE_FINGERPRINT' },
    });
  });

  it('recovers a stale processing crash to reconcile without publishing again', async () => {
    memory.publication!.status = 'processing';
    memory.publication!.updatedAt = new Date(NOW.getTime() - 16 * 60_000);
    const adapter = adapterWithPage();

    await processPublish(publishJob(1), processorContext(adapter));

    expect(memory.publication!.status).toBe('unknown');
    expect(memory.attempts).toMatchObject([{ outcome: 'sent_unknown' }]);
    expect(memory.outbox).toMatchObject([{ kind: 'reconcile', generation: 1 }]);
    expect(adapter.callCount('publish')).toBe(0);
  });

  it('touches before each of ten 60s photo uploads so a valid long publish never becomes stale', async () => {
    const hash = createHash('sha256').update(Buffer.alloc(0)).digest('hex');
    const media = Array.from({ length: 10 }, (_, index) => ({
      media_id: `media-${index}`,
      storage_key: `org/photo-${index}.jpg`,
      sha256: hash,
    }));
    memory.publication = publication({ content_type: 'multi_photo', media });
    memory.touchAdvanceMs = 60_000;
    const adapter = adapterWithPage();

    await processPublish(publishJob(1), processorContext(adapter));

    expect(memory.publication!.status).toBe('published');
    expect(memory.touchTimes).toHaveLength(10);
    expect(memory.touchTimes.map((time) => time.getTime() - NOW.getTime())).toEqual(
      Array.from({ length: 10 }, (_, index) => index * 60_000),
    );
    expect(Date.now() - NOW.getTime()).toBe(10 * 60_000);
    expect(isProcessingStale(memory.touchTimes.at(-1)!, new Date())).toBe(false);
  });

  it('streams video integrity, touches every upload chunk and queues permalink reconciliation', async () => {
    const bytes = Buffer.from('0123456789');
    const hash = createHash('sha256').update(bytes).digest('hex');
    memory.publication = publication({
      content_type: 'video',
      media: [{ media_id: 'video-1', storage_key: 'org/video.mp4', sha256: hash }],
    });
    const adapter = chunkingVideoAdapter(3);
    const ctx = processorContext(adapter, bytes);

    await processPublish(publishJob(1), ctx);

    expect(memory.publication!.status).toBe('published');
    expect(memory.publication!.providerPermalink).toBeNull();
    expect(memory.touchTimes).toHaveLength(3);
    expect(memory.attempts[0]).toMatchObject({
      outcome: 'ok',
      requestSummary: { type: 'video', file_size: bytes.length, chunks: 3 },
    });
    expect(memory.outbox.at(-1)).toMatchObject({
      kind: 'reconcile',
      generation: 11,
      availableAt: new Date(NOW.getTime() + 60_000),
    });
    expect(ctx.storage.get).not.toHaveBeenCalled();
    expect(ctx.storage.streamGet).toHaveBeenCalledWith('org/video.mp4');
  });

  it('retries a published video permalink at 1/5/15 minute generations without changing published status', async () => {
    const hash = createHash('sha256').update('video').digest('hex');
    memory.publication = publication({
      content_type: 'video',
      media: [{ media_id: 'video-1', storage_key: 'org/video.mp4', sha256: hash }],
    });
    memory.publication!.status = 'published';
    memory.publication!.providerPostId = 'provider-video';
    memory.publication!.publishedAt = NOW;
    const adapter = adapterWithPage();
    adapter.setPostStatus('provider-video', { permalink: null, videoStatus: 'processing' });
    const ctx = processorContext(adapter);

    await processReconcile(reconcileJob(11), ctx);
    expect(memory.publication!.status).toBe('published');
    expect(memory.outbox.at(-1)).toMatchObject({
      kind: 'reconcile',
      generation: 12,
      availableAt: new Date(NOW.getTime() + 5 * 60_000),
    });

    await processReconcile(reconcileJob(12), ctx);
    expect(memory.publication!.status).toBe('published');
    expect(memory.outbox.at(-1)).toMatchObject({
      kind: 'reconcile',
      generation: 13,
      availableAt: new Date(NOW.getTime() + 15 * 60_000),
    });

    adapter.setPostStatus('provider-video', {
      permalink: 'https://facebook.test/provider-video',
      videoStatus: 'ready',
    });
    await processReconcile(reconcileJob(13), ctx);
    expect(memory.publication!.status).toBe('published');
    expect(memory.publication!.providerPermalink).toBe('https://facebook.test/provider-video');
    expect(adapter.callCount('getPostPermalink')).toBe(3);
  });

  it('emits processing-failed review event while leaving a failed provider video published', async () => {
    const hash = createHash('sha256').update('video').digest('hex');
    memory.publication = publication({
      content_type: 'video',
      media: [{ media_id: 'video-1', storage_key: 'org/video.mp4', sha256: hash }],
    });
    memory.publication!.status = 'published';
    memory.publication!.providerPostId = 'provider-video';
    memory.publication!.publishedAt = NOW;
    const adapter = adapterWithPage();
    adapter.setPostStatus('provider-video', { permalink: null, videoStatus: 'error' });

    await processReconcile(reconcileJob(11), processorContext(adapter));

    expect(memory.publication!.status).toBe('published');
    expect(memory.publication!.needsReviewReason).toBe('PROVIDER_PROCESSING_FAILED');
    expect(memory.events.at(-1)).toMatchObject({
      type: 'publication.needs_review',
      payload: { reason: 'PROVIDER_PROCESSING_FAILED' },
    });
    expect(memory.outbox).toHaveLength(0);
  });

  it('does not reveal a page token when published reconcile has neither permalink work nor seed comments', async () => {
    memory.publication = publication({ content_type: 'text', seed_comments: [] });
    memory.publication!.status = 'published';
    memory.publication!.providerPostId = 'provider-text';
    memory.publication!.providerPermalink = 'https://facebook.test/provider-text';
    memory.publication!.publishedAt = NOW;
    const ctx = processorContext(adapterWithPage());

    await processReconcile(reconcileJob(1), ctx);

    expect(ctx.secrets.reveal).not.toHaveBeenCalled();
  });

  it('uses a fresh permalink reconcile generation after SENT_UNKNOWN review and retry-anyway generation bump', async () => {
    const bytes = Buffer.from('retry-anyway-video');
    const hash = createHash('sha256').update(bytes).digest('hex');
    memory.publication = publication({
      content_type: 'video',
      media: [{ media_id: 'video-1', storage_key: 'org/video.mp4', sha256: hash }],
    });
    const uncertainAdapter = adapterWithPage();
    uncertainAdapter.failNext('publish', 'SENT_UNKNOWN');

    await processPublish(publishJob(1), processorContext(uncertainAdapter, bytes));
    expect(memory.publication!.status).toBe('unknown');
    expect(memory.outbox.at(-1)).toMatchObject({ kind: 'reconcile', generation: 1 });
    await processReconcile(reconcileJob(1), processorContext(uncertainAdapter, bytes));
    expect(memory.publication!.status).toBe('needs_review');

    // Equivalent state produced by PublicationsService.retryAnyway: a fresh publication generation.
    memory.publication!.status = 'queued';
    memory.publication!.generation = 2;
    memory.publication!.needsReviewReason = null;
    const retryAdapter = chunkingVideoAdapter(1);
    const retryCtx = processorContext(retryAdapter, bytes);
    await processPublish(publishJob(2), retryCtx);

    expect(memory.publication!.status).toBe('published');
    expect(memory.outbox.at(-1)).toMatchObject({ kind: 'reconcile', generation: 21 });
    retryAdapter.setPostStatus('provider-video', {
      permalink: 'https://facebook.test/provider-video',
      videoStatus: 'ready',
    });
    await processReconcile(reconcileJob(21), retryCtx);
    expect(memory.publication!.providerPermalink).toBe('https://facebook.test/provider-video');
    expect(retryAdapter.callCount('getPostPermalink')).toBe(1);
  });

  it('never resends a seed comment after provider success becomes DB-uncertain', async () => {
    memory.publication = publication({ seed_comments: ['uncertain comment'] });
    memory.failSeedPostedTransitionOnce = true;
    const adapter = adapterWithPage();
    const ctx = processorContext(adapter);

    await expect(processPublish(publishJob(1), ctx)).rejects.toThrow('simulated DB write failure');
    expect(memory.publication!.status).toBe('published');
    expect(memory.comments).toMatchObject([{ status: 'failed', error: 'SEND_UNCERTAIN' }]);
    expect(adapter.callCount('createComment')).toBe(1);

    await processPublish(publishJob(1), ctx);
    expect(adapter.callCount('createComment')).toBe(1);
    expect(memory.comments).toHaveLength(1);
  });
});

function publication(payload: Record<string, unknown>) {
  return {
    id: PUBLICATION_ID,
    organizationId: ORGANIZATION_ID,
    facebookPageId: memory.page!.id,
    status: 'queued',
    generation: 1,
    attemptsCount: 0,
    nextRetryAt: null,
    scheduledAt: new Date(NOW.getTime() - 60_000),
    renderedPayload: { content_type: 'text', body: 'Approved body', ...payload },
    fingerprint: publicationFingerprint({
      pageId: memory.page!.id,
      contentType: 'text',
      body: typeof payload.body === 'string' ? payload.body : 'Approved body',
    }),
    providerPostId: null,
    providerPermalink: null,
    publishedAt: null,
    lastErrorClass: null,
    lastErrorMessage: null,
    needsReviewReason: null,
    updatedAt: new Date(NOW.getTime() - 1_000),
    campaignId: null,
  };
}

function adapterWithPage(publishedPosts: Parameters<FakeMetaAdapter['addPage']>[0]['publishedPosts'] = []) {
  const adapter = new FakeMetaAdapter({ now: () => new Date() });
  adapter.addPage({
    id: 'provider-page',
    name: 'Provider page',
    pageToken: 'plain-token',
    publishedPosts,
    capabilities: { canPublish: true, canManageEngagement: true },
  });
  return adapter;
}

function processorContext(adapter: FakeMetaAdapter, storageBytes = Buffer.alloc(0)) {
  return {
    adapter,
    storage: {
      get: vi.fn(async () => storageBytes),
      streamGet: vi.fn(async () => Readable.from([storageBytes])),
    },
    secrets: { reveal: vi.fn(async () => 'plain-token') },
    tenant: () => ({ pages: { findById: vi.fn(async () => memory.page) } }),
    logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
    systemDb: {},
    events: {},
  } as unknown as ProcessorContext;
}

function chunkingVideoAdapter(chunks: number): FakeMetaAdapter {
  class ChunkingVideoAdapter extends FakeMetaAdapter {
    override async publish(
      pageToken: string,
      pageId: string,
      payload: FrozenPayload,
      signal?: AbortSignal,
      hooks?: PublishHooks,
    ): Promise<{ providerPostId: string; permalink?: string }> {
      if (payload.type !== 'video' && payload.type !== 'reel' && payload.type !== 'story') {
        return super.publish(pageToken, pageId, payload, signal, hooks);
      }
      for (let index = 0; index < chunks; index += 1) {
        await hooks?.beforeMediaUpload?.({ storageKey: payload.media.storageKey, index, total: chunks });
      }
      return { providerPostId: 'provider-video' };
    }
  }
  const adapter = new ChunkingVideoAdapter({ now: () => new Date() });
  adapter.addPage({
    id: 'provider-page',
    name: 'Provider page',
    pageToken: 'plain-token',
    capabilities: { canPublish: true, canManageEngagement: true },
  });
  return adapter;
}

function publishJob(generation: number) {
  return {
    outboxId: `publish-${generation}`,
    organizationId: ORGANIZATION_ID,
    kind: 'publish' as const,
    aggregateId: PUBLICATION_ID,
    generation,
    payload: {},
  };
}

function reconcileJob(generation: number) {
  return {
    outboxId: `reconcile-${generation}`,
    organizationId: ORGANIZATION_ID,
    kind: 'reconcile' as const,
    aggregateId: PUBLICATION_ID,
    generation,
    payload: {},
  };
}
