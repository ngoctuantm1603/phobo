import { Inject, Injectable } from '@nestjs/common';
import {
  ApprovalRepository,
  BrandRepository,
  CampaignGenerationRepository,
  CampaignRepository,
  completeCampaignIfReady,
  ContentItemRepository,
  ContentVariantRepository,
  DomainEventRepository,
  FacebookPageRepository,
  OrganizationRepository,
  PageGrantRepository,
  PageMetricSnapshotRepository,
  PublicationRepository,
  withTenantTx,
  type CampaignKind,
  type Prisma,
  type TenantDb,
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
  renderCrossPromoTemplate,
  validateContentPayload,
  withCrossPromoRateLimit,
  type CampaignResolvedPlanItem,
  type CampaignSettings,
  type TenantContext,
  systemContext,
} from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import type { RequestActor } from '../auth/auth.types.js';
import { AuditService } from '../audit/audit.service.js';

const DUPLICATE_WINDOW_MS = 15 * 60_000;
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

interface ResolvedCampaignContent {
  versionId: string;
  approvalId: string;
  contentType: string;
  body: string | null;
  link: string | null;
  media: Array<{
    mediaId: string;
    storageKey: string;
    sha256: string;
    kind: 'image' | 'video';
    status: 'processing' | 'ready' | 'invalid';
  }>;
  seedComments: string[];
  variantId: string | null;
}

type CampaignTargetPage = NonNullable<Awaited<ReturnType<FacebookPageRepository['findById']>>>;

type CampaignMutation = {
  name?: string;
  brand_id?: string | null;
  kind?: CampaignKind;
  target_page_id?: string | null;
  starts_at?: string;
  ends_at?: string | null;
  settings?: unknown;
};

@Injectable()
export class CampaignsService {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  async list(ctx: TenantContext, query: { cursor?: string; limit?: number; kind?: CampaignKind }) {
    const page = await new CampaignRepository(ctx).list(query);
    return { data: page.data, next_cursor: page.nextCursor };
  }

  async get(ctx: TenantContext, id: string) {
    const campaign = await new CampaignRepository(ctx).findWithRelations(id);
    if (!campaign) throw notFound();
    return { data: campaign };
  }

  async sourceSuggestions(ctx: TenantContext, actor: RequestActor, targetPageId: string) {
    const pages = new FacebookPageRepository(ctx);
    const target = await pages.findById(targetPageId);
    if (!target || target.status !== 'active') throw notFound('Không tìm thấy Page mục tiêu active');

    const candidates = await pages.exportRows({ status: 'active' });
    const groupData = await pages.groupsTagsForPages(candidates.map((page) => page.id));
    const followers = new Map(
      (await new PageMetricSnapshotRepository(ctx).latestLifetime(candidates.map((page) => page.id)))
        .filter((row) => row.metric === 'followers_count')
        .map((row) => [row.facebookPageId, metricNumber(row.value)] as const),
    );
    const targetFollowers = followers.get(target.id) ?? null;
    const targetGroups = new Set((groupData.groups.get(target.id) ?? []).map((group) => group.id));

    if (actor.role !== 'owner' && actor.role !== 'admin') {
      actor.pageGrants ??= await new PageGrantRepository(ctx).mapForUser(actor.userId);
    }

    const data = candidates
      .filter((page) => page.id !== target.id)
      .filter((page) => (page.capabilities as { canPublish?: boolean } | null)?.canPublish === true)
      .filter((page) => can(actor, 'publication.schedule', { pageId: page.id }))
      .map((page) => {
        const sharedGroupIds = (groupData.groups.get(page.id) ?? [])
          .map((group) => group.id)
          .filter((groupId) => targetGroups.has(groupId));
        const sameBrand = !!target.brandId && page.brandId === target.brandId;
        return {
          page_id: page.id,
          name: page.name,
          followers: followers.get(page.id) ?? null,
          brand_id: page.brandId,
          same_brand: sameBrand,
          shared_group_ids: sharedGroupIds,
          eligible_group: sameBrand || sharedGroupIds.length > 0,
        };
      })
      .filter((page) => page.eligible_group)
      .filter(
        (page) => targetFollowers !== null && page.followers !== null && page.followers >= targetFollowers,
      )
      .map(({ eligible_group: _eligibleGroup, ...page }) => page)
      .sort((a, b) => (b.followers ?? 0) - (a.followers ?? 0) || a.name.localeCompare(b.name));

    return {
      target: { page_id: target.id, name: target.name, followers: targetFollowers },
      data,
    };
  }

  async growth(ctx: TenantContext, actor: RequestActor, id: string) {
    const campaigns = new CampaignRepository(ctx);
    const campaign = await campaigns.findById(id);
    if (!campaign) throw notFound();
    if (campaign.kind !== 'cross_promo' || !campaign.targetPageId) {
      throw validation('Growth chỉ áp dụng cho campaign cross_promo');
    }
    const target = await new FacebookPageRepository(ctx).findById(campaign.targetPageId);
    if (!target) throw notFound('Không tìm thấy Page mục tiêu');

    if (!['owner', 'admin', 'manager'].includes(actor.role)) {
      const grants = actor.pageGrants ?? (await new PageGrantRepository(ctx).mapForUser(actor.userId));
      const targetGrants = grants.get(target.id);
      if (!targetGrants?.has('view') && !targetGrants?.has('analytics')) {
        throw new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền xem tăng trưởng Page mục tiêu', 403);
      }
    }

    const settings = campaignSettingsSchema.parse(campaign.settings);
    const t0Date = localDateOnly(campaign.startsAt, settings.timezone);
    const cutoffs = [addUtcDays(t0Date, -14), t0Date, addUtcDays(t0Date, 7), addUtcDays(t0Date, 14)];
    const [baselineRow, t0Row, t7Row, t14Row] = await new PageMetricSnapshotRepository(ctx).followersAtDates(
      target.id,
      cutoffs,
    );
    const baseline = snapshotPoint(cutoffs[0]!, baselineRow?.snapshot ?? null);
    const t0 = snapshotPoint(cutoffs[1]!, t0Row?.snapshot ?? null);
    const t7 = growthPoint(cutoffs[2]!, t7Row?.snapshot ?? null, t0.followers);
    const t14 = growthPoint(cutoffs[3]!, t14Row?.snapshot ?? null, t0.followers);
    const baselineComparison = deltaPair(t0.followers, baseline.followers);
    const progress = await campaigns.publicationProgress(id);

    return {
      data: {
        campaign_id: campaign.id,
        target_page_id: target.id,
        target_page_name: target.name,
        published_count: progress.counts.published ?? 0,
        baseline,
        t0,
        t7,
        t14,
        baseline_comparison: baselineComparison,
      },
    };
  }

  async create(
    ctx: TenantContext,
    actor: RequestActor,
    input: CampaignMutation & { name: string; settings?: unknown },
    req: FastifyRequest,
  ) {
    const settings = await this.parseSettings(ctx, input.settings);
    const kind = input.kind ?? 'standard';
    const targetPageId = input.target_page_id ?? null;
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
      await this.assertCampaignShape(ctx, tx, kind, targetPageId);
      const row = await new CampaignRepository(ctx, tx).create({
        name: input.name,
        brandId: input.brand_id,
        kind,
        targetPageId,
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
      const current = await repo.findWithRelations(id);
      if (!current) throw notFound();
      if (!['draft', 'paused'].includes(current.status)) throw conflict('Chỉ sửa campaign draft/paused');
      if (input.brand_id && !(await new BrandRepository(ctx, tx).findById(input.brand_id))) {
        throw notFound('Không tìm thấy brand');
      }
      const settings =
        input.settings !== undefined ? await this.parseSettings(ctx, input.settings) : undefined;
      const kind = input.kind ?? current.kind;
      const targetPageId = input.target_page_id !== undefined ? input.target_page_id : current.targetPageId;
      await this.assertCampaignShape(
        ctx,
        tx,
        kind,
        targetPageId,
        current.targets.map((target) => target.facebookPageId),
      );
      const row = await repo.update(id, {
        name: input.name,
        brandId: input.brand_id,
        kind: input.kind,
        targetPageId: input.target_page_id,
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
      if (campaign.kind === 'cross_promo' && !campaign.targetPageId) {
        throw validation('Hãy chọn Page mục tiêu trước khi lưu Page nguồn');
      }
      if (campaign.kind === 'cross_promo' && campaign.targetPageId && ids.includes(campaign.targetPageId)) {
        throw validation('Page mục tiêu không thể đồng thời là Page nguồn');
      }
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
    return this.buildPreview(ctx, actor, id, undefined, campaignPlanningBoundary());
  }

  private async buildPreview(
    ctx: TenantContext,
    actor: RequestActor,
    id: string,
    db: TenantDb | undefined,
    planningNow: Date,
  ): Promise<CampaignPreview> {
    const campaign = await new CampaignRepository(ctx, db).findWithRelations(id);
    if (!campaign) throw notFound();
    if (campaign.status === 'cancelled' || campaign.status === 'completed') {
      throw conflict('Campaign đã kết thúc');
    }
    const settings = campaignSettingsSchema.parse(campaign.settings);
    const planningSettings = campaign.kind === 'cross_promo' ? withCrossPromoRateLimit(settings) : settings;
    const targetPage =
      campaign.kind === 'cross_promo' ? await this.requireTargetPage(ctx, db, campaign.targetPageId) : null;
    if (actor.role !== 'owner' && actor.role !== 'admin') {
      actor.pageGrants ??= await new PageGrantRepository(ctx, db).mapForUser(actor.userId);
    }
    const excluded: PlanWarning[] = [];
    const warnings: PlanWarning[] = [];
    const pages = campaign.targets
      .map((target) => target.facebookPage)
      .filter((page) => {
        if (campaign.kind === 'cross_promo' && page.id === campaign.targetPageId) {
          excluded.push({
            code: 'CROSS_PROMO_TARGET_AS_SOURCE',
            pageId: page.id,
            message: 'Page mục tiêu không thể đồng thời là Page nguồn',
          });
          return false;
        }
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
      settings: planningSettings,
      now: planningNow,
    });
    const pageNames = new Map(pages.map((page) => [page.id, page.name]));
    const contentTitles = new Map(contentRows.map((item) => [item.id, item.title]));
    const plan: PreviewPlanItem[] = [];
    const inPlan = new Map<string, number[]>();
    const publications = new PublicationRepository(ctx, db);
    for (const item of planned) {
      try {
        const resolved = await this.resolveForPage(ctx, db, item.contentItemId, item.pageId);
        const templateIssues = validateContentPayload(
          resolved.contentType as Parameters<typeof validateContentPayload>[0],
          {
            body: resolved.body,
            linkUrl: resolved.link,
            media: resolved.media.map((media) => ({
              id: media.mediaId,
              kind: media.kind,
              status: media.status,
            })),
            seedComments: resolved.seedComments,
          },
          { templateUsage: campaign.kind === 'cross_promo' ? 'cross_promo' : 'standard' },
        );
        if (templateIssues.length) {
          excluded.push({
            code: 'CONTENT_TEMPLATE_INVALID',
            pageId: item.pageId,
            contentId: item.contentItemId,
            message: templateIssues.map((issue) => issue.message).join('; '),
          });
          continue;
        }
        const rendered = this.renderForCampaign(campaign.kind, resolved, targetPage);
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
        if (
          campaign.kind === 'cross_promo' &&
          campaign.targetPageId &&
          (await this.hasCrossPromoRateConflict(
            ctx,
            db,
            campaign.targetPageId,
            item.pageId,
            at,
            settings.timezone,
          ))
        ) {
          warnings.push({
            code: 'CROSS_PROMO_RATE',
            pageId: item.pageId,
            contentId: item.contentItemId,
            scheduledAt: item.scheduledAtUtc,
            message: 'Page nguồn đã có bài đẩy chéo tới Page mục tiêu trong ngày này',
          });
        }
        plan.push({
          ...item,
          versionId: resolved.versionId,
          approvalId: resolved.approvalId,
          pageName: pageNames.get(item.pageId) ?? item.pageId,
          contentTitle: contentTitles.get(item.contentItemId) ?? item.contentItemId,
          ...(campaign.kind === 'cross_promo'
            ? { renderedBody: rendered.body, renderedLink: rendered.link }
            : {}),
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
    const planningNow = campaignPlanningBoundary();
    const now = new Date();
    try {
      return await withTenantTx(ctx, async (tx) => {
        const generations = new CampaignGenerationRepository(ctx, tx);
        const duplicate = await generations.findByIdempotencyKey(idempotencyKey);
        if (duplicate) return this.replayGeneration(duplicate, campaignId);
        const preview = await this.buildPreview(ctx, actor, campaignId, tx, planningNow);
        if (preview.plan_hash !== planHash) {
          throw new AppError(ErrorCodes.PLAN_CHANGED, 'Plan đã thay đổi, hãy preview lại', 409, {
            current_plan_hash: preview.plan_hash,
            plan: preview.plan,
            warnings: preview.warnings,
            excluded: preview.excluded,
          });
        }
        const campaigns = new CampaignRepository(ctx, tx);
        const campaign = await campaigns.findById(campaignId);
        if (!campaign) throw notFound();
        if (!['draft', 'active', 'paused'].includes(campaign.status)) throw conflict('Campaign đã đóng');
        const settings = campaignSettingsSchema.parse(campaign.settings);
        await this.assertCrossPromoRate(ctx, tx, campaign, preview.plan, settings.timezone);
        const targetPage =
          campaign.kind === 'cross_promo'
            ? await this.requireTargetPage(ctx, tx, campaign.targetPageId)
            : null;
        const idempotent = await generations.createIdempotent(
          {
            campaignId,
            planHash,
            idempotencyKey,
            createdBy: actor.userId,
            publicationCount: 0,
          },
          now,
        );
        if (idempotent.kind === 'conflict') {
          throw new AppError(
            ErrorCodes.IDEMPOTENCY_CONFLICT,
            'Idempotency-Key đã dùng cho campaign khác',
            409,
          );
        }
        if (idempotent.kind === 'replay') return this.replayGeneration(idempotent.generation, campaignId);
        const generation = idempotent.generation;
        let created = 0;
        const skipped: Array<{ pageId: string; contentItemId: string; reason: string }> = [];
        const publications = new PublicationRepository(ctx, tx);
        for (const item of preview.plan) {
          const current = await new ContentItemRepository(ctx, tx).findById(item.contentItemId);
          if (!current || current.status !== 'approved' || current.currentVersionId !== item.versionId) {
            throw new AppError(ErrorCodes.PLAN_CHANGED, 'Content version đã thay đổi', 409);
          }
          const approval = await new ApprovalRepository(ctx, tx).latestForVersion(item.versionId);
          if (!approval || approval.id !== item.approvalId || approval.decision !== 'approved') {
            throw new AppError(ErrorCodes.PLAN_CHANGED, 'Approval đã thay đổi', 409);
          }
          const page = await new FacebookPageRepository(ctx, tx).findById(item.pageId);
          if (
            !page ||
            page.status !== 'active' ||
            page.archivedAt ||
            (page.capabilities as { canPublish?: boolean } | null)?.canPublish !== true ||
            !can(actor, 'publication.schedule', { pageId: item.pageId })
          ) {
            throw new AppError(ErrorCodes.PLAN_CHANGED, 'Page permission/capability đã thay đổi', 409);
          }
          const at = new Date(item.scheduledAtUtc);
          const resolved = await this.resolveForPage(ctx, tx, item.contentItemId, item.pageId);
          if (resolved.versionId !== item.versionId || resolved.approvalId !== item.approvalId) {
            throw new AppError(ErrorCodes.PLAN_CHANGED, 'Frozen content đã thay đổi', 409);
          }
          const rendered = this.renderForCampaign(campaign.kind, resolved, targetPage);
          if (
            campaign.kind === 'cross_promo' &&
            (rendered.body !== item.renderedBody || rendered.link !== item.renderedLink)
          ) {
            throw new AppError(ErrorCodes.PLAN_CHANGED, 'Nội dung đẩy chéo đã thay đổi', 409);
          }
          const payload = {
            content_type: resolved.contentType,
            body: rendered.body,
            link: rendered.link,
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
            body: rendered.body,
            link: rendered.link,
            media: resolved.media,
          });
          const publication = await publications.createFrozenIfNoConflict({
            campaignId,
            campaignGenerationId: generation.id,
            contentItemId: item.contentItemId,
            contentVersionId: item.versionId,
            contentVariantId: resolved.variantId,
            approvalId: item.approvalId,
            facebookPageId: item.pageId,
            scheduledAt: at,
            renderedPayload: payload as Prisma.InputJsonValue,
            fingerprint,
            createdBy: actor.userId,
          });
          if (!publication) {
            skipped.push({
              pageId: item.pageId,
              contentItemId: item.contentItemId,
              reason: 'DUPLICATE_EXACT',
            });
            continue;
          }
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
          await this.audit.record(
            ctx,
            'publication.create',
            {
              targetId: publication.id,
              payload: { publicationId: publication.id, from: null, to: 'scheduled' },
            },
            req,
            tx,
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
      const skipped = ['queued', 'processing', 'unknown', 'reconciling'].reduce(
        (sum, status) => sum + (progress.counts[status] ?? 0),
        0,
      );
      return { data: changed, details: { affected, skipped } };
    });
  }

  async progress(ctx: TenantContext, id: string) {
    const exists = await new CampaignRepository(ctx).findById(id);
    if (!exists) throw notFound();
    await completeCampaignIfReady(ctx, id);
    const repo = new CampaignRepository(ctx);
    const [current, progress] = await Promise.all([repo.findById(id), repo.publicationProgress(id)]);
    if (!current) throw notFound();
    return { data: { campaignId: id, status: current.status, ...progress } };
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
      throw new AppError(ErrorCodes.IDEMPOTENCY_CONFLICT, 'Idempotency-Key đã dùng cho campaign khác', 409);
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

  private async resolveForPage(
    ctx: TenantContext,
    db: TenantDb | undefined,
    itemId: string,
    pageId: string,
  ): Promise<ResolvedCampaignContent> {
    const item = await new ContentItemRepository(ctx, db).findById(itemId);
    if (!item || item.status !== 'approved' || !item.currentVersion) {
      throw new ContentNotApprovedError(itemId);
    }
    const approval = await new ApprovalRepository(ctx, db).latestForVersion(item.currentVersion.id);
    if (!approval || approval.decision !== 'approved') throw new ContentNotApprovedError(itemId);
    const variant = await new ContentVariantRepository(ctx, db).findForPage(item.id, pageId);
    validateVariantOverrides(variant);
    const mediaRows =
      variant?.mediaMode === 'override'
        ? variant.media.map((row) => row.mediaAsset)
        : item.currentVersion.media.map((row) => row.mediaAsset);
    return {
      versionId: item.currentVersion.id,
      approvalId: approval.id,
      contentType: item.contentType,
      body: variant?.bodyOverride ?? item.currentVersion.body,
      link: variant?.linkOverride ?? item.currentVersion.linkUrl,
      media: mediaRows.map((media) => ({
        mediaId: media.id,
        storageKey: media.storageKey,
        sha256: media.sha256,
        kind: media.kind,
        status: media.status,
      })),
      seedComments: item.currentVersion.seedComments,
      variantId: variant?.id ?? null,
    };
  }

  private async assertCampaignShape(
    ctx: TenantContext,
    db: TenantDb | undefined,
    kind: CampaignKind,
    targetPageId: string | null,
    sourcePageIds: string[] = [],
  ): Promise<void> {
    if (kind === 'standard') {
      if (targetPageId) throw validation('Campaign standard không nhận target_page_id');
      return;
    }
    if (!targetPageId) return;
    await this.requireTargetPage(ctx, db, targetPageId);
    if (sourcePageIds.includes(targetPageId)) {
      throw validation('Page mục tiêu không thể đồng thời là Page nguồn');
    }
  }

  private async requireTargetPage(
    ctx: TenantContext,
    db: TenantDb | undefined,
    targetPageId: string | null,
  ): Promise<CampaignTargetPage> {
    if (!targetPageId) throw validation('Campaign cross_promo bắt buộc target_page_id');
    const page = await new FacebookPageRepository(ctx, db).findById(targetPageId);
    if (!page || page.status !== 'active') throw notFound('Không tìm thấy Page mục tiêu active');
    return page;
  }

  private renderForCampaign(
    kind: CampaignKind,
    resolved: ResolvedCampaignContent,
    targetPage: CampaignTargetPage | null,
  ): { body: string | null; link: string | null } {
    if (kind !== 'cross_promo') return { body: resolved.body, link: resolved.link };
    if (!targetPage) throw validation('Thiếu Page mục tiêu để render nội dung đẩy chéo');
    try {
      return {
        body: renderCrossPromoTemplate(resolved.body, {
          name: targetPage.name,
          providerPageId: targetPage.providerPageId,
        }),
        link: resolved.link,
      };
    } catch (error) {
      throw validation(error instanceof Error ? error.message : 'Không thể render biến cross_promo');
    }
  }

  private async hasCrossPromoRateConflict(
    ctx: TenantContext,
    db: TenantDb | undefined,
    targetPageId: string,
    sourcePageId: string,
    scheduledAt: Date,
    timezone: string,
  ): Promise<boolean> {
    const window = localDayWindow(scheduledAt, timezone);
    return new CampaignRepository(ctx, db).hasCrossPromoPublicationOnDay({
      targetPageId,
      sourcePageId,
      from: window.from,
      toExclusive: window.toExclusive,
    });
  }

  private async assertCrossPromoRate(
    ctx: TenantContext,
    db: TenantDb,
    campaign: { kind: CampaignKind; targetPageId: string | null },
    plan: PreviewPlanItem[],
    timezone: string,
  ): Promise<void> {
    if (campaign.kind !== 'cross_promo') return;
    if (!campaign.targetPageId) throw validation('Campaign cross_promo bắt buộc target_page_id');
    const repo = new CampaignRepository(ctx, db);
    const keys = plan
      .map((item) => ({
        item,
        day: localDayKey(new Date(item.scheduledAtUtc), timezone),
      }))
      .sort((a, b) => a.item.pageId.localeCompare(b.item.pageId) || a.day.localeCompare(b.day));
    const seen = new Set<string>();
    for (const { item, day } of keys) {
      const key = `${item.pageId}:${day}`;
      if (seen.has(key)) {
        throw crossPromoRate(campaign.targetPageId, item.pageId, day);
      }
      seen.add(key);
      await repo.lockCrossPromoRateKey(campaign.targetPageId, item.pageId, day);
    }
    for (const { item, day } of keys) {
      const window = localDayWindow(new Date(item.scheduledAtUtc), timezone);
      if (
        await repo.hasCrossPromoPublicationOnDay({
          targetPageId: campaign.targetPageId,
          sourcePageId: item.pageId,
          from: window.from,
          toExclusive: window.toExclusive,
        })
      ) {
        throw crossPromoRate(campaign.targetPageId, item.pageId, day);
      }
    }
  }

  private async parseSettings(ctx: TenantContext, raw: unknown): Promise<CampaignSettings> {
    let candidate = raw;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const object = raw as Record<string, unknown>;
      if (object.timezone === undefined) {
        const organization = await new OrganizationRepository(
          systemContext('campaign-settings-timezone'),
        ).findById(ctx.organizationId);
        if (!organization) throw notFound('Không tìm thấy organization');
        candidate = { ...object, timezone: organization.timezone };
      }
    }
    const parsed = campaignSettingsSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new AppError(ErrorCodes.VALIDATION, 'Campaign settings không hợp lệ', 422, {
        fields: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    return parsed.data;
  }
}

function notFound(message = 'Không tìm thấy campaign'): AppError {
  return new AppError(ErrorCodes.NOT_FOUND, message, 404);
}

function conflict(message: string): AppError {
  return new AppError(ErrorCodes.CONFLICT, message, 409);
}

function validation(message: string): AppError {
  return new AppError(ErrorCodes.VALIDATION, message, 422);
}

function crossPromoRate(targetPageId: string, sourcePageId: string, day: string): AppError {
  return new AppError(
    ErrorCodes.CROSS_PROMO_RATE,
    'Mỗi Page nguồn chỉ được đẩy chéo tối đa một bài/ngày tới cùng Page mục tiêu',
    422,
    { target_page_id: targetPageId, source_page_id: sourcePageId, day },
  );
}

function metricNumber(value: bigint): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new AppError(ErrorCodes.INTERNAL, 'Metric vượt giới hạn số an toàn', 500);
  }
  return number;
}

function snapshotPoint(cutoff: Date, snapshot: { value: bigint; metricDate: Date } | null) {
  return {
    date: dateKey(cutoff),
    followers: snapshot ? metricNumber(snapshot.value) : null,
    snapshot_date: snapshot ? dateKey(snapshot.metricDate) : null,
  };
}

function growthPoint(
  cutoff: Date,
  snapshot: { value: bigint; metricDate: Date } | null,
  baseline: number | null,
) {
  const point = snapshotPoint(cutoff, snapshot);
  return { ...point, ...deltaPair(point.followers, baseline) };
}

export function deltaPair(current: number | null, baseline: number | null) {
  if (current === null || baseline === null) return { delta: null, delta_pct: null };
  return {
    delta: current - baseline,
    delta_pct: baseline === 0 ? null : ((current - baseline) / Math.abs(baseline)) * 100,
  };
}

function addUtcDays(value: Date, days: number): Date {
  return new Date(value.getTime() + days * 86_400_000);
}

function dateKey(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function localDateOnly(value: Date, timezone: string): Date {
  const parts = zonedParts(value, timezone);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

function localDayKey(value: Date, timezone: string): string {
  return dateKey(localDateOnly(value, timezone));
}

function localDayWindow(value: Date, timezone: string) {
  const localDate = localDateOnly(value, timezone);
  const day = dateKey(localDate);
  const nextDay = dateKey(addUtcDays(localDate, 1));
  return {
    from: utcFromLocalMidnight(day, timezone),
    toExclusive: utcFromLocalMidnight(nextDay, timezone),
  };
}

function utcFromLocalMidnight(day: string, timezone: string): Date {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const naiveUtc = Date.UTC(year, month - 1, date);
  let candidate = naiveUtc;
  for (let index = 0; index < 3; index++) {
    const parts = zonedParts(new Date(candidate), timezone);
    const represented = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    candidate += naiveUtc - represented;
  }
  return new Date(candidate);
}

function zonedParts(value: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(value);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

function campaignPlanningBoundary(now = new Date()): Date {
  return new Date(Math.ceil((now.getTime() + 60_000) / 60_000) * 60_000);
}

function validateVariantOverrides(
  variant: Awaited<ReturnType<ContentVariantRepository['findForPage']>>,
): void {
  const fields: Array<{ field: string; message: string }> = [];
  if (variant?.bodyOverride !== null && variant?.bodyOverride !== undefined && !variant.bodyOverride.trim()) {
    fields.push({ field: 'body_override', message: 'body_override không được rỗng' });
  }
  if (variant?.linkOverride !== null && variant?.linkOverride !== undefined) {
    const value = variant.linkOverride.trim();
    let valid = false;
    if (value) {
      try {
        const url = new URL(value);
        valid = url.protocol === 'http:' || url.protocol === 'https:';
      } catch {
        valid = false;
      }
    }
    if (!valid) {
      fields.push({ field: 'link_override', message: 'link_override phải là URL http/https hợp lệ' });
    }
  }
  if (fields.length) {
    throw new AppError(ErrorCodes.VALIDATION, 'Variant không hợp lệ để tạo publication', 422, { fields });
  }
}
