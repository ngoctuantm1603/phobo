import type { Prisma, Publication, PublicationStatus } from '../generated/prisma/client.js';
import {
  TenantRepository,
  SystemRepository,
  assertTenantRow,
  assertTenantRows,
  clampLimit,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';
import { claimDuePublications } from '../tooling/claim.js';

export interface PublicationListQuery extends CursorQuery {
  status?: PublicationStatus;
  pageId?: string;
  campaignId?: string;
  from?: Date;
  to?: Date;
}

export interface CreateFrozenPublicationInput {
  campaignId?: string | null;
  campaignGenerationId?: string | null;
  contentItemId: string;
  contentVersionId: string;
  contentVariantId?: string | null;
  approvalId: string;
  facebookPageId: string;
  scheduledAt: Date;
  renderedPayload: Prisma.InputJsonValue;
  fingerprint: string;
  createdBy: string;
}

export type PublicationPatch = Partial<
  Pick<
    Publication,
    | 'scheduledAt'
    | 'generation'
    | 'attemptsCount'
    | 'nextRetryAt'
    | 'providerPostId'
    | 'providerPermalink'
    | 'publishedAt'
    | 'lastErrorClass'
    | 'lastErrorMessage'
    | 'needsReviewReason'
    | 'pausedAt'
    | 'cancelledAt'
  >
>;

export class PublicationRepository extends TenantRepository {
  async list(query: PublicationListQuery = {}): Promise<Page<Publication>> {
    const limit = clampLimit(query.limit);
    const rows = await this.db.publication.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.pageId ? { facebookPageId: query.pageId } : {}),
        ...(query.campaignId ? { campaignId: query.campaignId } : {}),
        ...(query.from || query.to ? { scheduledAt: { gte: query.from, lte: query.to } } : {}),
        ...(query.cursor ? { id: { gt: query.cursor } } : {}),
      },
      take: limit + 1,
      orderBy: { id: 'asc' },
    });
    return toPage(assertTenantRows(rows, this.ctx, 'Publication'), limit);
  }

  async findById(id: string) {
    const row = await this.db.publication.findUnique({
      where: { id },
      include: {
        attempts: { orderBy: [{ attemptNo: 'asc' }, { id: 'asc' }] },
        seedComments: { orderBy: { sortOrder: 'asc' } },
      },
    });
    return row ? assertTenantRow(row, this.ctx, 'Publication') : null;
  }

  async createFrozen(input: CreateFrozenPublicationInput): Promise<Publication> {
    const row = await this.db.publication.create({
      data: {
        organizationId: this.organizationId,
        campaignId: input.campaignId ?? null,
        campaignGenerationId: input.campaignGenerationId ?? null,
        contentItemId: input.contentItemId,
        contentVersionId: input.contentVersionId,
        contentVariantId: input.contentVariantId ?? null,
        approvalId: input.approvalId,
        facebookPageId: input.facebookPageId,
        scheduledAt: input.scheduledAt,
        renderedPayload: input.renderedPayload,
        fingerprint: input.fingerprint,
        createdBy: input.createdBy,
      },
    });
    return assertTenantRow(row, this.ctx, 'Publication');
  }

  /**
   * Campaign generation uses this path so a concurrent exact-schedule winner
   * becomes a per-item skip instead of aborting the surrounding transaction.
   * Prisma emits INSERT ... ON CONFLICT DO NOTHING RETURNING on PostgreSQL.
   */
  async createFrozenIfNoConflict(input: CreateFrozenPublicationInput): Promise<Publication | null> {
    const rows = await this.db.publication.createManyAndReturn({
      data: [
        {
          organizationId: this.organizationId,
          campaignId: input.campaignId ?? null,
          campaignGenerationId: input.campaignGenerationId ?? null,
          contentItemId: input.contentItemId,
          contentVersionId: input.contentVersionId,
          contentVariantId: input.contentVariantId ?? null,
          approvalId: input.approvalId,
          facebookPageId: input.facebookPageId,
          scheduledAt: input.scheduledAt,
          renderedPayload: input.renderedPayload,
          fingerprint: input.fingerprint,
          createdBy: input.createdBy,
        },
      ],
      skipDuplicates: true,
    });
    const row = rows[0];
    return row ? assertTenantRow(row, this.ctx, 'Publication') : null;
  }

  async findConflicts(pageId: string, versionId: string, at: Date, windowMs: number): Promise<Publication[]> {
    if (!Number.isFinite(windowMs) || windowMs < 0) throw new RangeError('windowMs must be nonnegative');
    const rows = await this.db.publication.findMany({
      where: {
        facebookPageId: pageId,
        contentVersionId: versionId,
        status: { not: 'cancelled' },
        scheduledAt: { gte: new Date(at.getTime() - windowMs), lte: new Date(at.getTime() + windowMs) },
      },
      orderBy: { scheduledAt: 'asc' },
    });
    return assertTenantRows(rows, this.ctx, 'Publication');
  }

  async transition(
    id: string,
    from: PublicationStatus[],
    to: PublicationStatus,
    patch: PublicationPatch = {},
  ): Promise<boolean> {
    if (from.length === 0) return false;
    const result = await this.db.publication.updateMany({
      where: { id, status: { in: from } },
      data: { ...patch, status: to },
    });
    return result.count === 1;
  }

  /**
   * Heartbeat for an in-flight provider publish. The status fence is deliberate:
   * a late upload callback must never update (or otherwise resurrect) a row that
   * has already left `processing` via recovery or another concurrent transition.
   */
  async touch(id: string): Promise<boolean> {
    const result = await this.db.publication.updateMany({
      where: { id, status: 'processing' },
      data: { updatedAt: new Date() },
    });
    return result.count === 1;
  }

  async transitionStaleProcessing(
    id: string,
    staleBefore: Date,
    to: PublicationStatus,
    patch: PublicationPatch = {},
  ): Promise<boolean> {
    const result = await this.db.publication.updateMany({
      where: { id, status: 'processing', updatedAt: { lte: staleBefore } },
      data: { ...patch, status: to },
    });
    return result.count === 1;
  }

  async bulkPause(campaignId: string): Promise<number> {
    const result = await this.db.publication.updateMany({
      where: { campaignId, status: 'scheduled', pausedAt: null },
      data: { pausedAt: new Date() },
    });
    return result.count;
  }

  async bulkResume(campaignId: string): Promise<number> {
    const result = await this.db.publication.updateMany({
      where: { campaignId, status: 'scheduled', pausedAt: { not: null } },
      data: { pausedAt: null },
    });
    return result.count;
  }

  async bulkCancel(campaignId: string): Promise<number> {
    const result = await this.db.publication.updateMany({
      where: { campaignId, status: { in: ['scheduled', 'failed_retryable', 'needs_review'] } },
      data: { status: 'cancelled', cancelledAt: new Date() },
    });
    return result.count;
  }
}

export class PublicationSystemRepository extends SystemRepository {
  /** Digest counts the final status within the 24-hour window by updated_at, not every historical transition. */
  async dailyDigestCounts(
    organizationId: string,
    since: Date,
    until: Date = new Date(),
  ): Promise<{
    published: number;
    failed: number;
    needsReview: number;
  }> {
    const where = { organizationId, updatedAt: { gte: since, lt: until } };
    const [published, failed, needsReview] = await Promise.all([
      this.db.publication.count({ where: { ...where, status: 'published' } }),
      this.db.publication.count({
        where: { ...where, status: { in: ['failed_retryable', 'failed_permanent'] } },
      }),
      this.db.publication.count({ where: { ...where, status: 'needs_review' } }),
    ]);
    return { published, failed, needsReview };
  }

  async dailyDigestMetrics(
    organizationId: string,
    since: Date,
    until: Date = new Date(),
  ): Promise<{
    published: number;
    failed: number;
    needs_review: number;
    campaigns_completed: number;
    connections_needs_reconnect: number;
    jobs_failed: number;
  }> {
    const [publications, campaigns, connections, failed] = await Promise.all([
      this.dailyDigestCounts(organizationId, since, until),
      this.db.campaign.count({
        where: { organizationId, status: 'completed', updatedAt: { gte: since, lt: until } },
      }),
      this.db.metaConnection.count({ where: { organizationId, status: 'needs_reconnect' } }),
      this.db.domainEvent.count({
        where: { organizationId, type: 'worker.job_failed', occurredAt: { gte: since, lt: until } },
      }),
    ]);
    return {
      published: publications.published,
      failed: publications.failed,
      needs_review: publications.needsReview,
      campaigns_completed: campaigns,
      connections_needs_reconnect: connections,
      jobs_failed: failed,
    };
  }
  claimDueAndEnqueue(organizationId: string, limit = 100, now: Date = new Date()): Promise<Publication[]> {
    return claimDuePublications(this.db, organizationId, limit, now);
  }

  /** @deprecated Scheduler should call claimDueAndEnqueue. Kept while the worker migrates. */
  claimDue(limit: number, now: Date, organizationId: string): Promise<Publication[]> {
    return this.claimDueAndEnqueue(organizationId, limit, now);
  }

  async findById(id: string): Promise<Publication | null> {
    return this.db.publication.findUnique({ where: { id } });
  }

  async transition(
    id: string,
    from: PublicationStatus[],
    to: PublicationStatus,
    patch: PublicationPatch = {},
  ): Promise<boolean> {
    if (!from.length) return false;
    const result = await this.db.publication.updateMany({
      where: { id, status: { in: from } },
      data: { ...patch, status: to },
    });
    return result.count === 1;
  }

  findForReconcile(limit = 100): Promise<Publication[]> {
    return this.db.publication.findMany({
      where: { status: { in: ['unknown', 'reconciling'] } },
      orderBy: { scheduledAt: 'asc' },
      take: clampLimit(limit),
    });
  }
}
