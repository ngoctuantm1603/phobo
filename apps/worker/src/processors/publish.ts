import { createHash } from 'node:crypto';
import {
  completeCampaignIfReady,
  DomainEventRepository,
  JobOutboxRepository,
  PublicationAttemptRepository,
  PublicationRepository,
  SeedCommentRepository,
  withTenantTx,
} from '@phobo/database';
import { MetaApiError, metaErrorLogFields, type FrozenPayload } from '@phobo/meta-adapter';
import { publicationRetryDelayMs, reconcileRetryDelayMs, tenantContext } from '@phobo/shared';
import type { StorageAdapter } from '@phobo/storage';
import type { OutboxJob } from '../dispatcher/dispatcher.js';
import { markConnectionNeedsReconnect } from '../meta-connection.js';
import { isProcessingStale, recoverProcessingPublication } from '../scheduler/processing-recovery.js';
import type { ProcessorContext } from './registry.js';

export interface RenderedPublication {
  content_type: 'text' | 'photo' | 'multi_photo' | 'link' | 'video' | 'reel' | 'story';
  body?: string;
  link?: string;
  media?: { media_id: string; storage_key: string; sha256: string }[];
  seed_comments?: string[];
}

export function parseRenderedPublication(raw: unknown): RenderedPublication {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new MetaApiError('FATAL', 'INVALID_PAYLOAD');
  const value = raw as Record<string, unknown>;
  const type = value.content_type;
  if (!['text', 'photo', 'multi_photo', 'link', 'video', 'reel', 'story'].includes(String(type)))
    throw new MetaApiError('FATAL', 'UNSUPPORTED_IN_V1');
  const media = value.media === undefined ? [] : value.media;
  if (
    !Array.isArray(media) ||
    media.some((m) => !m || typeof m.storage_key !== 'string' || !/^[a-f0-9]{64}$/i.test(String(m.sha256)))
  ) {
    throw new MetaApiError('FATAL', 'INVALID_MEDIA');
  }
  const comments = value.seed_comments === undefined ? [] : value.seed_comments;
  if (!Array.isArray(comments) || comments.length > 10 || comments.some((v) => typeof v !== 'string')) {
    throw new MetaApiError('FATAL', 'INVALID_SEED_COMMENTS');
  }
  return {
    content_type: type as RenderedPublication['content_type'],
    body: typeof value.body === 'string' ? value.body : '',
    link: typeof value.link === 'string' ? value.link : '',
    media: media as RenderedPublication['media'],
    seed_comments: comments as string[],
  };
}

export function toMetaPayload(payload: RenderedPublication): FrozenPayload {
  const message = payload.body ?? '';
  if (payload.content_type === 'text') return { type: 'text', message };
  if (payload.content_type === 'link') return { type: 'link', message, link: payload.link ?? '' };
  if (isVideoPublication(payload.content_type)) {
    const media = payload.media ?? [];
    if (media.length !== 1) throw new MetaApiError('FATAL', 'MEDIA_SHAPE');
    return {
      type: payload.content_type,
      message,
      media: { storageKey: media[0]!.storage_key, sha256: media[0]!.sha256 },
    };
  }
  return {
    type: 'photo',
    message,
    media: (payload.media ?? []).map((m) => ({ storageKey: m.storage_key, sha256: m.sha256 })),
  };
}

export async function verifyMediaIntegrity(
  payload: RenderedPublication,
  storage: Pick<StorageAdapter, 'get' | 'streamGet'>,
): Promise<{ fileSize: number | null }> {
  let fileSize: number | null = null;
  for (const media of payload.media ?? []) {
    const actual = isVideoPublication(payload.content_type)
      ? await hashStorageStream(storage, media.storage_key)
      : await hashStorageBuffer(storage, media.storage_key);
    if (actual.sha256 !== media.sha256.toLowerCase()) {
      throw new MetaApiError('FATAL', 'MEDIA_CHANGED');
    }
    if (isVideoPublication(payload.content_type)) fileSize = actual.size;
  }
  return { fileSize };
}

async function hashStorageBuffer(
  storage: Pick<StorageAdapter, 'get'>,
  storageKey: string,
): Promise<{ sha256: string; size: number }> {
  try {
    const bytes = await storage.get(storageKey);
    return { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
  } catch {
    throw new MetaApiError('FATAL', 'MEDIA_UNAVAILABLE');
  }
}

async function hashStorageStream(
  storage: Pick<StorageAdapter, 'streamGet'>,
  storageKey: string,
): Promise<{ sha256: string; size: number }> {
  try {
    const stream = await storage.streamGet(storageKey);
    const hash = createHash('sha256');
    let size = 0;
    for await (const value of stream) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      hash.update(chunk);
      size += chunk.length;
    }
    return { sha256: hash.digest('hex'), size };
  } catch (error) {
    if (error instanceof MetaApiError) throw error;
    throw new MetaApiError('FATAL', 'MEDIA_UNAVAILABLE');
  }
}

export async function processPublish(job: OutboxJob, ctx: ProcessorContext): Promise<void> {
  const org = tenantContext(job.organizationId, null);
  const publications = new PublicationRepository(org);
  const row = await publications.findById(job.aggregateId);
  if (!row) return;
  if (row.status === 'published') {
    await resumeSeedCommentsForPublished(ctx, row);
    return;
  }
  if (row.generation !== job.generation) return;
  if (row.status === 'processing') {
    if (isProcessingStale(row.updatedAt)) await recoverProcessingPublication(row);
    return;
  }
  if (row.status === 'failed_retryable') {
    if (!row.nextRetryAt || row.nextRetryAt.getTime() > Date.now()) return;
    if (!(await publications.transition(row.id, ['failed_retryable'], 'queued', { nextRetryAt: null })))
      return;
  } else if (row.status !== 'queued') {
    return;
  }
  const started = Date.now();
  const attemptNo = row.attemptsCount + 1;
  const processingStarted = await publications.transition(row.id, ['queued'], 'processing');
  if (!processingStarted) return;
  let outcome: 'ok' | 'not_sent' | 'sent_unknown' | 'permission' | 'fatal' = 'fatal';
  let provider: { providerPostId: string; permalink?: string } | null = null;
  let failure: unknown;
  let payload: RenderedPublication | null = null;
  let page: Awaited<ReturnType<ReturnType<ProcessorContext['tenant']>['pages']['findById']>> = null;
  let token: string | null = null;
  let providerCallStarted = false;
  let uploadChunks = 0;
  let mediaFileSize: number | null = null;

  try {
    payload = parseRenderedPublication(row.renderedPayload);
    page = await ctx.tenant(row.organizationId).pages.findById(row.facebookPageId);
    if (!page || page.status !== 'active') throw new MetaApiError('PERMISSION', 'PAGE_NOT_ACTIVE');
    if (!ctx.adapter) throw new MetaApiError('NOT_SENT', 'META_ADAPTER_UNAVAILABLE');
    mediaFileSize = (await verifyMediaIntegrity(payload, ctx.storage)).fileSize;
    token = await ctx.secrets.reveal(page.pageTokenEnc, {
      organizationId: row.organizationId,
      capability: 'publish',
      resourceType: 'facebook_pages',
      resourceId: page.id,
      aadField: 'page_token',
    });
    providerCallStarted = true;
    provider = await ctx.adapter.publish(token, page.providerPageId, toMetaPayload(payload), undefined, {
      beforeMediaUpload: async () => {
        uploadChunks += 1;
        if (!(await publications.touch(row.id))) {
          throw new MetaApiError('SENT_UNKNOWN', 'PUBLICATION_PROCESSING_LOST');
        }
      },
    });
    outcome = 'ok';
  } catch (error) {
    failure = error;
    const kind = error instanceof MetaApiError ? error.kind : providerCallStarted ? 'SENT_UNKNOWN' : 'FATAL';
    outcome =
      kind === 'NOT_SENT'
        ? 'not_sent'
        : kind === 'SENT_UNKNOWN'
          ? 'sent_unknown'
          : kind === 'PERMISSION'
            ? 'permission'
            : 'fatal';
  }

  const errorClass =
    outcome === 'ok' ? null : failure instanceof MetaApiError ? failure.kind : 'SENT_UNKNOWN';
  if (failure instanceof MetaApiError) {
    ctx.logger.warn(
      { publicationId: row.id, errorClass, ...metaErrorLogFields(failure, 'publish') },
      'Meta publish failed',
    );
  }
  const errorMessage = failure instanceof Error ? failure.message.slice(0, 256) : null;
  const now = new Date();
  const retryMs = outcome === 'not_sent' && attemptNo < 5 ? publicationRetryDelayMs(attemptNo) : null;
  const newStatus =
    outcome === 'ok'
      ? 'published'
      : outcome === 'sent_unknown'
        ? 'unknown'
        : retryMs !== null
          ? 'failed_retryable'
          : 'failed_permanent';

  const updated = await withTenantTx(org, async (tx) => {
    const repo = new PublicationRepository(org, tx);
    const moved = await repo.transition(row.id, ['processing'], newStatus, {
      attemptsCount: attemptNo,
      ...(outcome === 'ok'
        ? {
            providerPostId: provider!.providerPostId,
            providerPermalink: provider!.permalink ?? null,
            publishedAt: now,
          }
        : {}),
      ...(outcome !== 'ok' ? { lastErrorClass: errorClass, lastErrorMessage: errorMessage } : {}),
      ...(retryMs !== null
        ? { nextRetryAt: new Date(now.getTime() + retryMs), generation: row.generation + 1 }
        : {}),
    });
    if (!moved) return false;
    await new PublicationAttemptRepository(org, tx).append({
      publicationId: row.id,
      attemptNo,
      generation: row.generation,
      startedAt: new Date(started),
      finishedAt: now,
      outcome:
        outcome === 'not_sent'
          ? 'not_sent'
          : outcome === 'sent_unknown'
            ? 'sent_unknown'
            : outcome === 'permission'
              ? 'permission'
              : outcome === 'fatal'
                ? 'fatal'
                : 'ok',
      requestSummary: {
        type: payload?.content_type ?? 'invalid',
        bodyLength: payload?.body?.length ?? 0,
        mediaCount: payload?.media?.length ?? 0,
        ...(payload && isVideoPublication(payload.content_type)
          ? { file_size: mediaFileSize, chunks: uploadChunks }
          : {}),
      },
      responseSummary:
        payload && isVideoPublication(payload.content_type)
          ? { class: errorClass, post_id: provider?.providerPostId ?? null }
          : { class: errorClass, providerIdPresent: Boolean(provider?.providerPostId) },
      providerErrorCode:
        failure instanceof MetaApiError && failure.code !== undefined ? String(failure.code) : null,
      providerErrorSubcode:
        failure instanceof MetaApiError && failure.subcode !== undefined ? String(failure.subcode) : null,
      latencyMs: Date.now() - started,
    });
    const events = new DomainEventRepository(org, tx);
    const outbox = new JobOutboxRepository(org, tx);
    if (outcome === 'ok') {
      await events.append(
        {
          type: 'publication.published',
          aggregateType: 'publication',
          aggregateId: row.id,
          payload: { publicationId: row.id },
        },
        ['notify'],
      );
      if (payload && isVideoPublication(payload.content_type) && !provider?.permalink) {
        const reconcileGeneration = row.generation * 10 + 1;
        await outbox.enqueue({
          kind: 'reconcile',
          aggregateId: row.id,
          generation: reconcileGeneration,
          availableAt: new Date(now.getTime() + (reconcileRetryDelayMs(1) ?? 60_000)),
        });
      }
    } else if (outcome === 'sent_unknown') {
      await outbox.enqueue({
        kind: 'reconcile',
        aggregateId: row.id,
        generation: 1,
        availableAt: new Date(now.getTime() + 60_000),
      });
    } else {
      await events.append(
        {
          type: 'publication.failed',
          aggregateType: 'publication',
          aggregateId: row.id,
          payload: { class: errorClass },
        },
        ['notify'],
      );
      if (retryMs !== null)
        await outbox.enqueue({
          kind: 'publish',
          aggregateId: row.id,
          generation: row.generation + 1,
          availableAt: new Date(now.getTime() + retryMs),
        });
      if (outcome === 'permission' && page) {
        await markConnectionNeedsReconnect(org, tx, page.metaConnectionId, {
          pageId: page.id,
          pageStatus: failure instanceof MetaApiError && failure.code === 190 ? 'disconnected' : 'limited',
          lastError: failure instanceof MetaApiError && failure.code === 190 ? 'token_190' : 'permission',
        });
      }
    }
    return true;
  });

  if (updated && row.campaignId && ['published', 'failed_permanent'].includes(newStatus)) {
    await completeCampaignIfReady(org, row.campaignId);
  }

  if (updated && outcome === 'ok' && payload && token && provider && page) {
    await ensureAndDeliverSeedComments(
      ctx,
      row.organizationId,
      row.id,
      payload,
      page,
      token,
      provider.providerPostId,
    );
  }
}

export function isVideoPublication(
  type: RenderedPublication['content_type'],
): type is 'video' | 'reel' | 'story' {
  return type === 'video' || type === 'reel' || type === 'story';
}

async function resumeSeedCommentsForPublished(
  ctx: ProcessorContext,
  row: {
    id: string;
    organizationId: string;
    facebookPageId: string;
    providerPostId: string | null;
    renderedPayload: unknown;
  },
): Promise<void> {
  if (!row.providerPostId) return;
  const payload = parseRenderedPublication(row.renderedPayload);
  if ((payload.seed_comments ?? []).length === 0) return;
  const page = await ctx.tenant(row.organizationId).pages.findById(row.facebookPageId);
  if (!page) return;
  const token = await ctx.secrets.reveal(page.pageTokenEnc, {
    organizationId: row.organizationId,
    capability: 'publish',
    resourceType: 'facebook_pages',
    resourceId: page.id,
    aadField: 'page_token',
  });
  await ensureAndDeliverSeedComments(
    ctx,
    row.organizationId,
    row.id,
    payload,
    page,
    token,
    row.providerPostId,
  );
}

export async function ensureAndDeliverSeedComments(
  ctx: ProcessorContext,
  organizationId: string,
  publicationId: string,
  payload: RenderedPublication,
  page: { capabilities: unknown },
  token: string,
  objectId: string,
): Promise<void> {
  const comments = payload.seed_comments ?? [];
  if (comments.length === 0) return;
  const org = tenantContext(organizationId, null);
  const repo = new SeedCommentRepository(org);
  let existing = await repo.list(publicationId);
  const existingOrders = new Set(existing.map((comment) => comment.sortOrder));
  for (const [sortOrder, body] of comments.entries()) {
    if (existingOrders.has(sortOrder)) continue;
    try {
      await repo.create({ publicationId, sortOrder, body });
      existingOrders.add(sortOrder);
    } catch (error) {
      existing = await repo.list(publicationId);
      if (!existing.some((comment) => comment.sortOrder === sortOrder)) throw error;
      existingOrders.add(sortOrder);
    }
  }
  await deliverSeedComments(ctx, organizationId, publicationId, page.capabilities, token, objectId);
}

export async function deliverSeedComments(
  ctx: ProcessorContext,
  organizationId: string,
  publicationId: string,
  capabilities: unknown,
  token: string,
  objectId: string,
): Promise<void> {
  const org = tenantContext(organizationId, null);
  const repo = new SeedCommentRepository(org);
  const canEngage = (capabilities as { canManageEngagement?: boolean } | null)?.canManageEngagement === true;
  for (const comment of await repo.list(publicationId)) {
    if (comment.status !== 'pending') continue;
    if (!canEngage || !ctx.adapter) {
      await repo.transition(comment.id, 'pending', 'skipped', { error: 'CAPABILITY_MISSING' });
      continue;
    }
    // There is no provider idempotency key for createComment. Claim by moving pending
    // to failed/uncertain before the provider call. A crash after Meta accepts the
    // comment therefore cannot cause an automatic resend on replay.
    const claimed = await repo.transition(comment.id, 'pending', 'failed', { error: 'SEND_UNCERTAIN' });
    if (!claimed) continue;
    let result: { providerCommentId: string };
    try {
      result = await ctx.adapter.createComment(token, objectId, comment.body);
    } catch (error) {
      const errorKind = error instanceof MetaApiError ? error.kind : 'COMMENT_FAILED';
      await repo.transition(comment.id, 'failed', errorKind === 'NOT_SENT' ? 'pending' : 'failed', {
        error: errorKind,
      });
      continue;
    }
    const posted = await repo.transition(comment.id, 'failed', 'posted', {
      providerCommentId: result.providerCommentId,
      error: null,
    });
    if (!posted) {
      throw new Error('SEED_COMMENT_POST_STATE_LOST');
    }
  }
}
