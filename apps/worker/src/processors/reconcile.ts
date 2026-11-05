import {
  DomainEventRepository,
  JobOutboxRepository,
  PublicationRepository,
  SeedCommentRepository,
  withTenantTx,
} from '@phobo/database';
import { MetaApiError } from '@phobo/meta-adapter';
import { publicationFingerprint, reconcileRetryDelayMs, tenantContext } from '@phobo/shared';
import type { OutboxJob } from '../dispatcher/dispatcher.js';
import type { ProcessorContext } from './registry.js';
import { deliverSeedComments, parseRenderedPublication, type RenderedPublication } from './publish.js';

/** Reconcile is read-only towards Meta: never call publish again when delivery is uncertain. */
export async function processReconcile(job: OutboxJob, ctx: ProcessorContext): Promise<void> {
  const org = tenantContext(job.organizationId, null);
  const publications = new PublicationRepository(org);
  const row = await publications.findById(job.aggregateId);
  if (!row || !['unknown', 'reconciling'].includes(row.status)) return;
  if (!(await publications.transition(row.id, ['unknown', 'reconciling'], 'reconciling'))) return;

  let matches: { id: string; permalinkUrl: string | null }[] = [];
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
    const payload = parseRenderedPublication(row.renderedPayload);
    frozenPayload = payload;
    pageToken = token;
    const posts = await ctx.adapter.listPublishedPosts(
      token,
      page.providerPageId,
      new Date(row.scheduledAt.getTime() - 15 * 60_000).toISOString(),
      new Date().toISOString(),
      100,
    );
    // Graph's published_posts endpoint does not return original asset sha256. Never
    // claim an image match based on message alone (would create false positives).
    if (payload.content_type === 'text') {
      matches = posts.filter(
        (post) =>
          post.attachments.length === 0 &&
          publicationFingerprint({
            pageId: row.facebookPageId,
            contentType: payload.content_type,
            body: post.message,
            link: null,
          }) === row.fingerprint,
      );
    }
  } catch (error) {
    unavailable = true;
    ctx.logger.warn(
      { publicationId: row.id, errorClass: error instanceof MetaApiError ? error.kind : 'RECONCILE_ERROR' },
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
          publishedAt: new Date(),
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
        const comments = new SeedCommentRepository(org, tx);
        for (const [i, body] of (frozenPayload?.seed_comments ?? []).entries()) {
          await comments.create({ publicationId: row.id, sortOrder: i, body });
        }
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
    await deliverSeedComments(ctx, row.organizationId, row.id, pageCapabilities, pageToken, matches[0]!.id);
  }
}
