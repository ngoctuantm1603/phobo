import { Inject, Injectable } from '@nestjs/common';
import {
  ApprovalRepository,
  BrandRepository,
  CampaignGenerationRepository,
  CampaignRepository,
  ContentItemRepository,
  ContentVariantRepository,
  DomainEventRepository,
  FacebookPageRepository,
  PageGrantRepository,
  PublicationRepository,
  withTenantTx,
  type Prisma,
} from '@phobo/database';
import { can } from '@phobo/permissions';
import {
  AppError,
  ContentNotApprovedError,
  ErrorCodes,
  campaignPlanHash,
  campaignSettingsSchema,
  planCampaign,
  publicationFingerprint,
  type CampaignResolvedPlanItem,
  type TenantContext,
} from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import type { RequestActor } from '../auth/auth.types.js';
import { AuditService } from '../audit/audit.service.js';
import { ContentService } from '../content/content.service.js';

const DUPLICATE_WINDOW_MS = 15 * 60_000;
const PENDING_STATUSES = new Set([
  'scheduled',
  'queued',
  'processing',
  'unknown',
  'reconciling',
  'needs_review',
]);
const MAX_CAMPAIGN_PLAN = 1000;

interface PreviewPlanItem extends CampaignResolvedPlanItem {
  pageName: string;
  contentTitle: string;
}

interface PlanWarning {
  code: string;
  pageId?: string;
  contentId?: string;
  scheduledAt?: string;
  message: string;
}

interface CampaignPreview {
  plan: PreviewPlanItem[];
  warnings: PlanWarning[];
  excluded: PlanWarning[];
  plan_hash: string;
  counts: { pages: number; contents: number; planned: number; excluded: number; warnings: number };
}

type CampaignMutation = {
  name?: string;
  brand_id?: string | null;
  starts_at?: string;
  ends_at?: string | null;
  settings?: unknown;
};

@Injectable()
export class CampaignsService {
  constructor(
    @Inject(ContentService) private readonly content: ContentService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(ctx: TenantContext, query: { cursor?: string; limit?: number }) {
    const page = await new CampaignRepository(ctx).list(query);
    return { data: page.data, next_cursor: page.nextCursor };
  }

  async get(ctx: TenantContext, id: string) {
    const campaign = await new CampaignRepository(ctx).findWithRelations(id);
    if (!campaign) throw notFound();
    return { data: campaign };
  }

  async create(
    ctx: TenantContext,
    actor: RequestActor,
    input: CampaignMutation & { name: string; settings: unknown },
    req: FastifyRequest,
  ) {
    const settings = campaignSettingsSchema.parse(input.settings);
    const startsAt = new Date(input.starts_at ?? settings.schedule.startAt);
    const endsAt =
      input.ends_at === undefined
        ? settings.schedule.endAt
          ? new Date(settings.schedule.endAt)
          : null
        : input.ends_at
          ? new Date(input.ends_at)
          : null;
    return withTenantTx(ctx, async (tx) => {
      if (input.brand_id && !(await new BrandRepository(ctx, tx).findById(input.brand_id))) {
        throw notFound('Không tìm thấy brand');
      }
      const row = await new CampaignRepository(ctx, tx).create({
        name: input.name,
        brandId: input.brand_id,
        startsAt,
        endsAt,
        settings: settings as Prisma.InputJsonValue,
        createdBy: actor.userId,
      });
      await this.audit.record(
        ctx,
        'campaign.create',
        { targetId: row.id, payload: { campaignId: row.id } },
        req,
        tx,
      );
      return { data: row };
    });
  }

  async update(ctx: TenantContext, id: string, input: CampaignMutation, req: FastifyRequest) {
    return withTenantTx(ctx, async (tx) => {
      const repo = new CampaignRepository(ctx, tx);
      const current = await repo.findById(id);
      if (!current) throw notFound();
      if (!['draft', 'paused'].includes(current.status)) throw conflict('Chỉ sửa campaign draft/paused');
      if (input.brand_id && !(await new BrandRepository(ctx, tx).findById(input.brand_id))) {
        throw notFound('Không tìm thấy brand');
      }
      const settings = input.settings ? campaignSettingsSchema.parse(input.settings) : undefined;
      const row = await repo.update(id, {
        name: input.name,
        brandId: input.brand_id,
        startsAt: input.starts_at ? new Date(input.starts_at) : undefined,
        endsAt: input.ends_at === undefined ? undefined : input.ends_at ? new Date(input.ends_at) : null,
        settings: settings as Prisma.InputJsonValue | undefined,
      });
      if (!row) throw conflict('Campaign đã thay đổi trạng thái');
      await this.audit.record(
        ctx,
        'campaign.update',
        { targetId: id, payload: { campaignId: id, changedKeys: Object.keys(input) } },
        req,
        tx,
      );
      return { data: row };
    });
  }

  async targets(
    ctx: TenantContext,
    id: string,
    input: { page_ids?: string[]; group_ids?: string[]; tag_ids?: string[] },
    req: FastifyRequest,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const repo = new CampaignRepository(ctx, tx);
      const campaign = await repo.findById(id);
      if (!campaign) throw notFound();
      if (!['draft', 'paused'].includes(campaign.status)) throw conflict('Chỉ sửa targets khi draft/paused');
      const pages = new FacebookPageRepository(ctx, tx);
      const fromGroups = await pages.resolveTargets({
        groupIds: input.group_ids ?? [],
        tagIds: input.tag_ids ?? [],
      });
      const direct = await Promise.all((input.page_ids ?? []).map((pageId) => pages.findById(pageId)));
      if (direct.some((page) => !page)) throw notFound('Một hoặc nhiều Page không thuộc organization');
      const ids = [...new Set([...(input.page_ids ?? []), ...fromGroups])];
      const updated = await repo.replaceTargets(id, ids);
      if (!updated) throw conflict('Campaign không ở trạng thái cho phép sửa');
      await this.audit.record(
        ctx,
        'campaign.targets',
        { targetId: id, payload: { campaignId: id, count: ids.length } },
        req,
        tx,
      );
      return { data: updated };
    });
  }

  async contents(ctx: TenantContext, id: string, contentIds: string[], req: FastifyRequest) {
    return withTenantTx(ctx, async (tx) => {
      const repo = new CampaignRepository(ctx, tx);
      const campaign = await repo.findById(id);
      if (!campaign) throw notFound();
      if (!['draft', 'paused'].includes(campaign.status)) throw conflict('Chỉ sửa contents khi draft/paused');
      const contentRepo = new ContentItemRepository(ctx, tx);
      for (const contentId of new Set(contentIds)) {
        if (!(await contentRepo.findById(contentId))) throw notFound('Content không thuộc organization');
      }
      const updated = await repo.replaceContents(id, contentIds);
      if (!updated) throw conflict('Campaign không ở trạng thái cho phép sửa');
      await this.audit.record(
        ctx,
        'campaign.contents',
        { targetId: id, payload: { campaignId: id, count: new Set(contentIds).size } },
        req,
        tx,
      );
      return { data: updated };
    });
  }

  /** Pure-read preview. Does not create domain events, audit logs, or mutate campaign. */
  async preview(ctx: TenantContext, actor: RequestActor, id: string): Promise<CampaignPreview> {
    const campaign = await new CampaignRepository(ctx).findWithRelations(id);
    if (!campaign) throw notFound();
    if (campaign.status === 'cancelled' || campaign.status === 'completed') {
      throw conflict('Campaign đã kết thúc');
    }
    const settings = campaignSettingsSchema.parse(campaign.settings);
    if (actor.role !== 'owner' && actor.role !== 'admin') {
      actor.pageGrants ??= await new PageGrantRepository(ctx).mapForUser(actor.userId);
    }
    const excluded: PlanWarning[] = [];
    const warnings: PlanWarning[] = [];
    const pages = campaign.targets
      .map((target) => target.facebookPage)
      .filter((page) => {
        if (
          page.status !== 'active' ||
          page.archivedAt ||
          (page.capabilities as { canPublish?: boolean } | null)?.canPublish !== true
        ) {
          excluded.push({
            code: 'PAGE_CANNOT_PUBLISH',
            pageId: page.id,
            message: 'Page không active hoặc thiếu can_publish',
          });
          return false;
        }
        if (!can(actor, 'publication.schedule', { pageId: page.id })) {
          excluded.push({
            code: 'PAGE_PUBLISH_FORBIDDEN',
            pageId: page.id,
            message: 'Không có publish grant trên Page',
          });
          return false;
        }
        return true;
      });
    const contentRows = campaign.contents.map((link) => link.contentItem);
    if (pages.length * contentRows.length > MAX_CAMPAIGN_PLAN) {
      throw new AppError(ErrorCodes.VALIDATION, 'Campaign vượt 1.000 publication', 422);
    }

    const planned = planCampaign({
      campaignId: campaign.id,
      targets: pages.map((page) => ({ pageId: page.id })),
      contents: contentRows.map((content) => ({ contentItemId: content.id })),
      settings,
      now: new Date(Date.now() + 60_000),
    });
    const pageNames = new Map(pages.map((page) => [page.id, page.name]));
    const contentTitles = new Map(contentRows.map((item) => [item.id, item.title]));
    const plan: PreviewPlanItem[] = [];
    const inPlan = new Map<string, number[]>();
    const publications = new PublicationRepository(ctx);
    for (const item of planned) {
      try {
        const resolved = await this.content.resolveForPage(ctx, item.contentItemId, item.pageId);
        if (['video', 'reel', 'story'].includes(resolved.contentType)) {
          excluded.push({
            code: 'UNSUPPORTED_IN_V1',
            pageId: item.pageId,
            contentId: item.contentItemId,
            message: 'Video/reel/story chưa được hỗ trợ ở V1',
          });
          continue;
        }
        const at = new Date(item.scheduledAtUtc);
        const conflicts = await publications.findConflicts(
          item.pageId,
          resolved.versionId,
          at,
          DUPLICATE_WINDOW_MS,
        );
        if (conflicts.length) {
          warnings.push({
            code: 'DUPLICATE_WINDOW',
            pageId: item.pageId,
            contentId: item.contentItemId,
            scheduledAt: item.scheduledAtUtc,
            message: 'Đã có publication cùng version trong cửa sổ ±15 phút',
          });
        }
        const key = item.pageId + ':' + resolved.versionId;
        const previous = inPlan.get(key) ?? [];
        if (previous.some((time) => Math.abs(time - at.getTime()) <= DUPLICATE_WINDOW_MS)) {
          warnings.push({
            code: 'DUPLICATE_WINDOW',
            pageId: item.pageId,
            contentId: item.contentItemId,
            scheduledAt: item.scheduledAtUtc,
            message: 'Các publication trong plan cách nhau không quá 15 phút',
          });
        }
        previous.push(at.getTime());
        inPlan.set(key, previous);
        plan.push({
          ...item,
          versionId: resolved.versionId,
          approvalId: resolved.approvalId,
          pageName: pageNames.get(item.pageId) ?? item.pageId,
          contentTitle: contentTitles.get(item.contentItemId) ?? item.contentItemId,
        });
      } catch (error) {
        if (!(error instanceof ContentNotApprovedError) && !(error instanceof AppError)) throw error;
        excluded.push({
          code: 'CONTENT_NOT_APPROVED',
          pageId: item.pageId,
          contentId: item.contentItemId,
          message: 'Content chưa approved hoặc variant không hợp lệ',
        });
      }
    }
    return {
      plan,
      warnings,
      excluded,
      plan_hash: campaignPlanHash(plan),
      counts: {
        pages: pages.length,
        contents: contentRows.length,
        planned: plan.length,
        excluded: excluded.length,
        warnings: warnings.length,
      },
    };
  }

  async generate(
    ctx: TenantContext,
    actor: RequestActor,
    campaignId: string,
    idempotencyKey: string,
    planHash: string,
    req: FastifyRequest,
  ) {
    const keys = new CampaignGenerationRepository(ctx);
    const existing = await keys.findByIdempotencyKey(idempotencyKey);
    if (existing) return this.replayGeneration(existing, campaignId);
    const preview = await this.preview(ctx, actor, campaignId);
    if (preview.plan_hash !== planHash) {
      throw new AppError('PLAN_CHANGED' as never, 'Plan đã thay đổi, hãy preview lại', 409, {
        current_plan_hash: preview.plan_hash,
        plan: preview.plan,
        warnings: preview.warnings,
        excluded: preview.excluded,
      });
    }
    const now = new Date();
    try {
      return await withTenantTx(ctx, async (tx) => {
        const campaigns = new CampaignRepository(ctx, tx);
        const campaign = await campaigns.findById(campaignId);
        if (!campaign) throw notFound();
        if (!['draft', 'active', 'paused'].includes(campaign.status)) throw conflict('Campaign đã đóng');
        const generations = new CampaignGenerationRepository(ctx, tx);
        const duplicate = await generations.findByIdempotencyKey(idempotencyKey);
        if (duplicate) return this.replayGeneration(duplicate, campaignId);
        const generation = await generations.create({
          campaignId,
          planHash,
          idempotencyKey,
          createdBy: actor.userId,
          publicationCount: 0,
        });
        let created = 0;
        const skipped: Array<{ pageId: string; contentItemId: string; reason: string }> = [];
        const publications = new PublicationRepository(ctx, tx);
        for (const item of preview.plan) {
          const current = await new ContentItemRepository(ctx, tx).findById(item.contentItemId);
          if (!current || current.status !== 'approved' || current.currentVersionId !== item.versionId) {
            throw new AppError('PLAN_CHANGED' as never, 'Content version đã thay đổi', 409);
          }
          const approval = await new ApprovalRepository(ctx, tx).latestForVersion(item.versionId);
          if (!approval || approval.id !== item.approvalId || approval.decision !== 'approved') {
            throw new AppError('PLAN_CHANGED' as never, 'Approval đã thay đổi', 409);
          }
          const page = await new FacebookPageRepository(ctx, tx).findById(item.pageId);
          if (
            !page ||
            page.status !== 'active' ||
            (page.capabilities as { canPublish?: boolean } | null)?.canPublish !== true ||
            !can(actor, 'publication.schedule', { pageId: item.pageId })
          ) {
            throw new AppError('PLAN_CHANGED' as never, 'Page permission/capability đã thay đổi', 409);
          }
          const at = new Date(item.scheduledAtUtc);
          const exact = await publications.findConflicts(item.pageId, item.versionId, at, 0);
          if (exact.length) {
            skipped.push({
              pageId: item.pageId,
              contentItemId: item.contentItemId,
              reason: 'DUPLICATE_EXACT',
            });
            continue;
          }
          const resolved = await this.content.resolveForPage(ctx, item.contentItemId, item.pageId);
          if (resolved.versionId !== item.versionId || resolved.approvalId !== item.approvalId) {
            throw new AppError('PLAN_CHANGED' as never, 'Frozen content đã thay đổi', 409);
          }
          const variant = await new ContentVariantRepository(ctx, tx).findForPage(
            item.contentItemId,
            item.pageId,
          );
          const payload = {
            content_type: resolved.contentType,
            body: resolved.body,
            link: resolved.link,
            media: resolved.media.map((media) => ({
              media_id: media.mediaId,
              storage_key: media.storageKey,
              sha256: media.sha256,
            })),
            seed_comments: resolved.seedComments,
          };
          const fingerprint = publicationFingerprint({
            pageId: item.pageId,
            contentType: resolved.contentType,
            body: resolved.body,
            link: resolved.link,
            media: resolved.media,
          });
          const publication = await publications.createFrozen({
            campaignId,
            campaignGenerationId: generation.id,
            contentItemId: item.contentItemId,
            contentVersionId: item.versionId,
            contentVariantId: variant?.id ?? null,
            approvalId: item.approvalId,
            facebookPageId: item.pageId,
            scheduledAt: at,
            renderedPayload: payload as Prisma.InputJsonValue,
            fingerprint,
            createdBy: actor.userId,
          });
          await new DomainEventRepository(ctx, tx).append(
            {
              type: 'publication.scheduled',
              aggregateType: 'publication',
              aggregateId: publication.id,
              payload: {
                publicationId: publication.id,
                pageId: publication.facebookPageId,
                scheduledAt: at.toISOString(),
                generation: publication.generation,
              },
            },
            ['notify'],
          );
          created += 1;
        }
        await generations.setPublicationCount(generation.id, created);
        await campaigns.setStatus(campaignId, ['draft', 'paused', 'active'], 'active');
        await this.audit.record(
          ctx,
          'campaign.generate',
          {
            targetId: campaignId,
            payload: { campaignId, generationId: generation.id, count: created, planHash },
          },
          req,
          tx,
        );
        return {
          data: {
            generationId: generation.id,
            campaignId,
            publication_count: created,
            plan_hash: planHash,
            skipped,
            createdAt: now.toISOString(),
          },
        };
      });
    } catch (error) {
      // A simultaneous generate may have won the unique (organization, idempotency_key).
      const winning = await keys.findByIdempotencyKey(idempotencyKey);
      if (winning) return this.replayGeneration(winning, campaignId);
      throw error;
    }
  }

  async changeStatus(
    ctx: TenantContext,
    id: string,
    action: 'pause' | 'resume' | 'cancel',
    req: FastifyRequest,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const campaigns = new CampaignRepository(ctx, tx);
      const current = await campaigns.findById(id);
      if (!current) throw notFound();
      const transitions = {
        pause: { from: ['active'], to: 'paused' },
        resume: { from: ['paused'], to: 'active' },
        cancel: { from: ['draft', 'active', 'paused'], to: 'cancelled' },
      } as const;
      const desired = transitions[action];
      if (!(desired.from as readonly string[]).includes(current.status)) {
        throw conflict('Trạng thái campaign không cho phép ' + action);
      }
      const publications = new PublicationRepository(ctx, tx);
      const progress = await campaigns.publicationProgress(id);
      const affected =
        action === 'pause'
          ? await publications.bulkPause(id)
          : action === 'resume'
            ? await publications.bulkResume(id)
            : await campaigns.bulkCancelScheduled(id);
      const changed = await campaigns.setStatus(id, [...desired.from], desired.to);
      if (!changed) throw conflict('Campaign đã được cập nhật đồng thời');
      await this.audit.record(
        ctx,
        action === 'pause' ? 'campaign.pause' : action === 'resume' ? 'campaign.resume' : 'campaign.cancel',
        { targetId: id, payload: { campaignId: id, affected } },
        req,
        tx,
      );
      return { data: changed, details: { affected, skipped: progress.total - affected } };
    });
  }

  async progress(ctx: TenantContext, id: string) {
    return withTenantTx(ctx, async (tx) => {
      const repo = new CampaignRepository(ctx, tx);
      const current = await repo.findById(id);
      if (!current) throw notFound();
      const progress = await repo.publicationProgress(id);
      const hasPending = Object.entries(progress.counts).some(
        ([status, count]) => PENDING_STATUSES.has(status) && count > 0,
      );
      if (current.status === 'active' && !hasPending && (progress.counts.published ?? 0) > 0) {
        const updated = await repo.setStatus(id, ['active'], 'completed');
        if (updated) {
          await new DomainEventRepository(ctx, tx).append(
            {
              type: 'campaign.completed',
              aggregateType: 'campaign',
              aggregateId: id,
              payload: { campaignId: id, counts: progress.counts },
            },
            ['notify'],
          );
          return { data: { campaignId: id, status: updated.status, ...progress } };
        }
      }
      return { data: { campaignId: id, status: current.status, ...progress } };
    });
  }

  private replayGeneration(
    generation: {
      id: string;
      campaignId: string;
      planHash: string;
      publicationCount: number;
      createdAt: Date;
    },
    campaignId: string,
  ) {
    if (generation.campaignId !== campaignId) {
      throw new AppError('IDEMPOTENCY_CONFLICT' as never, 'Idempotency-Key đã dùng cho campaign khác', 409);
    }
    return {
      data: {
        generationId: generation.id,
        campaignId: generation.campaignId,
        publication_count: generation.publicationCount,
        plan_hash: generation.planHash,
        skipped: [],
        createdAt: generation.createdAt.toISOString(),
        replay: true,
      },
    };
  }
}

function notFound(message = 'Không tìm thấy campaign'): AppError {
  return new AppError(ErrorCodes.NOT_FOUND, message, 404);
}

function conflict(message: string): AppError {
  return new AppError(ErrorCodes.CONFLICT, message, 409);
}
