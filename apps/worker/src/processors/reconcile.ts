import {
  completeCampaignIfReady,
  DomainEventRepository,
  JobOutboxRepository,
  PublicationRepository,
  withTenantTx,
} from '@phobo/database';
import { MetaApiError, metaErrorLogFields, type PublishedPost } from '@phobo/meta-adapter';
import { publicationFingerprint, reconcileRetryDelayMs, tenantContext } from '@phobo/shared';
import type { OutboxJob } from '../dispatcher/dispatcher.js';
import type { ProcessorContext } from './registry.js';
import {
  ensureAndDeliverSeedComments,
  isVideoPublication,
  parseRenderedPublication,
  type RenderedPublication,
} from './publish.js';

export function matchesPublishedPost(
  post: PublishedPost,
  pageId: string,
  payload: RenderedPublication,
  expectedFingerprint: string,
): boolean {
  // Current PublishedPost data exposes neither original media sha256 nor link target.
  // Reusing the frozen values would only prove "same message + expected payload", not
  // that Meta actually contains the same media/link. Be conservative: only text posts
  // have enough provider data to reproduce the frozen fingerprint exactly.
  if (payload.content_type !== 'text') return false;
  if (payload.content_type === 'text' && post.attachments.length > 0) return false;
  return (
    publicationFingerprint({
      pageId,
      contentType: payload.content_type,
      body: post.message,
      link: payload.link,
      media: payload.media,
    }) === expectedFingerprint
  );
}

/** Reconcile is read-only towards Meta: never call publish again when delivery is uncertain. */
export async function processReconcile(job: OutboxJob, ctx: ProcessorContext): Promise<void> {
  const org = tenantContext(job.organizationId, null);
  const publications = new PublicationRepository(org);
  const row = await publications.findById(job.aggregateId);
  if (!row) return;
  if (row.status === 'published' && row.providerPostId) {
    const providerPostId = row.providerPostId;
    const payload = parseRenderedPublication(row.renderedPayload);
    const needsPermalink = isVideoPublication(payload.content_type) && !row.providerPermalink;
    const hasSeedComments = (payload.seed_comments ?? []).length > 0;
    if (!needsPermalink && !hasSeedComments) return;
    const page = await ctx.tenant(row.organizationId).pages.findById(row.facebookPageId);
    if (!page) return;
    const token = await ctx.secrets.reveal(page.pageTokenEnc, {
      organizationId: row.organizationId,
      capability: 'publish',
      resourceType: 'facebook_pages',
      resourceId: page.id,
      aadField: 'page_token',
    });
    if (needsPermalink) {
      await reconcilePublishedVideoPermalink(job, ctx, row, providerPostId, token);
    }
    if (hasSeedComments) {
      await ensureAndDeliverSeedComments(
        ctx,
        row.organizationId,
        row.id,
        payload,
        page,
        token,
        providerPostId,
      );
    }
    return;
  }
  if (!['unknown', 'reconciling'].includes(row.status)) return;
  if (!(await publications.transition(row.id, ['unknown', 'reconciling'], 'reconciling'))) return;

  const initialPayload = parseRenderedPublication(row.renderedPayload);
  if (initialPayload.content_type !== 'text') {
    await withTenantTx(org, async (tx) => {
      const repo = new PublicationRepository(org, tx);
      if (
        await repo.transition(row.id, ['reconciling'], 'needs_review', {
          needsReviewReason: 'UNVERIFIABLE_FINGERPRINT',
        })
      ) {
        await new DomainEventRepository(org, tx).append(
          {
            type: 'publication.needs_review',
            aggregateType: 'publication',
            aggregateId: row.id,
            payload: { reason: 'UNVERIFIABLE_FINGERPRINT' },
          },
          ['notify'],
        );
      }
    });
    if (row.campaignId) await completeCampaignIfReady(org, row.campaignId);
    return;
  }

  let matches: PublishedPost[] = [];
  let unavailable = false;
  let pageToken: string | null = null;
  let pageCapabilities: unknown = null;
  let frozenPayload: RenderedPublication | null = null;
  try {
    if (!ctx.adapter) throw new MetaApiError('NOT_SENT', 'ADAPTER_UNAVAILABLE');
    const page = await ctx.tenant(row.organizationId).pages.findById(row.facebookPageId);
    if (!page) throw new MetaApiError('PERMISSION', 'PAGE_NOT_FOUND');
    pageCapabilities = page.capabilities;
    const token = await ctx.secrets.reveal(page.pageTokenEnc, {
      organizationId: row.organizationId,
      capability: 'publish',
      resourceType: 'facebook_pages',
      resourceId: page.id,
      aadField: 'page_token',
    });
    const payload = initialPayload;
    frozenPayload = payload;
    pageToken = token;
    const posts = await ctx.adapter.listPublishedPosts(
      token,
      page.providerPageId,
      new Date(row.scheduledAt.getTime() - 15 * 60_000).toISOString(),
      new Date().toISOString(),
      100,
    );
    matches = posts.filter((post) =>
      matchesPublishedPost(post, row.facebookPageId, payload, row.fingerprint),
    );
  } catch (error) {
    unavailable = true;
    ctx.logger.warn(
      {
        publicationId: row.id,
        errorClass: error instanceof MetaApiError ? error.kind : 'RECONCILE_ERROR',
        ...(error instanceof MetaApiError ? metaErrorLogFields(error, 'reconcile') : {}),
      },
      'publication reconciliation unavailable',
    );
  }

  const retryMs = reconcileRetryDelayMs(job.generation);
  const published = await withTenantTx(org, async (tx) => {
    const repo = new PublicationRepository(org, tx);
    const events = new DomainEventRepository(org, tx);
    if (matches.length === 1) {
      const match = matches[0]!;
      if (
        await repo.transition(row.id, ['reconciling'], 'published', {
          providerPostId: match.id,
          providerPermalink: match.permalinkUrl,
          publishedAt: validPublishedAt(match.createdTime),
          needsReviewReason: null,
        })
      ) {
        await events.append(
          {
            type: 'publication.published',
            aggregateType: 'publication',
            aggregateId: row.id,
            payload: { publicationId: row.id, reconciled: true },
          },
          ['notify'],
        );
        return true;
      }
      return false;
    }
    if (retryMs !== null && job.generation < 3) {
      if (await repo.transition(row.id, ['reconciling'], 'unknown')) {
        await new JobOutboxRepository(org, tx).enqueue({
          kind: 'reconcile',
          aggregateId: row.id,
          generation: job.generation + 1,
          availableAt: new Date(Date.now() + retryMs),
        });
      }
      return false;
    }
    const reason = unavailable
      ? 'RECONCILE_UNAVAILABLE'
      : frozenPayload?.content_type !== 'text'
        ? 'UNVERIFIABLE_FINGERPRINT'
        : matches.length > 1
          ? 'MULTIPLE_MATCHES'
          : 'NO_MATCH';
    if (await repo.transition(row.id, ['reconciling'], 'needs_review', { needsReviewReason: reason })) {
      await events.append(
        {
          type: 'publication.needs_review',
          aggregateType: 'publication',
          aggregateId: row.id,
          payload: { reason },
        },
        ['notify'],
      );
    }
    return false;
  });
  if (published && pageToken && matches.length === 1) {
    await ensureAndDeliverSeedComments(
      ctx,
      row.organizationId,
      row.id,
      frozenPayload!,
      { capabilities: pageCapabilities },
      pageToken,
      matches[0]!.id,
    );
  }
  if (row.campaignId) await completeCampaignIfReady(org, row.campaignId);
}

async function reconcilePublishedVideoPermalink(
  job: OutboxJob,
  ctx: ProcessorContext,
  row: {
    id: string;
    organizationId: string;
    generation: number;
    needsReviewReason: string | null;
  },
  providerPostId: string,
  token: string,
): Promise<void> {
  if (row.needsReviewReason === 'PROVIDER_PROCESSING_FAILED') return;

  let permalink: string | null = null;
  let videoStatus: 'processing' | 'ready' | 'error' | null = null;
  try {
    if (!ctx.adapter) throw new MetaApiError('NOT_SENT', 'ADAPTER_UNAVAILABLE');
    const provider = await ctx.adapter.getPostPermalink(token, providerPostId);
    permalink = provider.permalink;
    videoStatus = provider.videoStatus;
  } catch (error) {
    ctx.logger.warn(
      {
        publicationId: row.id,
        errorClass: error instanceof MetaApiError ? error.kind : 'RECONCILE_ERROR',
        ...(error instanceof MetaApiError ? metaErrorLogFields(error, 'reconcile') : {}),
      },
      'published video permalink reconciliation unavailable',
    );
  }

  const org = tenantContext(row.organizationId, null);
  if (videoStatus === 'error') {
    await withTenantTx(org, async (tx) => {
      const repo = new PublicationRepository(org, tx);
      if (
        await repo.transition(row.id, ['published'], 'published', {
          needsReviewReason: 'PROVIDER_PROCESSING_FAILED',
        })
      ) {
        await new DomainEventRepository(org, tx).append(
          {
            type: 'publication.needs_review',
            aggregateType: 'publication',
            aggregateId: row.id,
            payload: { reason: 'PROVIDER_PROCESSING_FAILED' },
          },
          ['notify'],
        );
      }
    });
    return;
  }

  if (permalink) {
    await new PublicationRepository(org).transition(row.id, ['published'], 'published', {
      providerPermalink: permalink,
      needsReviewReason: null,
    });
    return;
  }

  const attempt = permalinkReconcileAttempt(job.generation, row.generation);
  if (attempt >= 3) return;
  const nextAttempt = attempt + 1;
  const nextGeneration = permalinkReconcileGeneration(row.generation, nextAttempt, job.generation);
  const retryMs = reconcileRetryDelayMs(nextAttempt);
  if (retryMs === null) return;
  await new JobOutboxRepository(org).enqueue({
    kind: 'reconcile',
    aggregateId: row.id,
    generation: nextGeneration,
    availableAt: new Date(Date.now() + retryMs),
  });
}

function permalinkReconcileAttempt(jobGeneration: number, publicationGeneration: number): number {
  const base = publicationGeneration * 10;
  return jobGeneration > base && jobGeneration <= base + 9 ? jobGeneration - base : jobGeneration;
}

function permalinkReconcileGeneration(
  publicationGeneration: number,
  attempt: number,
  currentJobGeneration: number,
): number {
  const base = publicationGeneration * 10;
  return currentJobGeneration > base && currentJobGeneration <= base + 9 ? base + attempt : attempt;
}

function validPublishedAt(value: string): Date {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : new Date();
}
