import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ContentVariantRepository,
  completeCampaignIfReady,
  DomainEventRepository,
  FacebookPageRepository,
  IdempotencyKeyRepository,
  PageGrantRepository,
  PublicationAttemptRepository,
  PublicationRepository,
  PublicationSystemRepository,
  withTenantTx,
  type Publication,
  type PublicationListQuery,
  type PublicationPatch,
  type PublicationStatus,
  type TenantDb,
} from '@phobo/database';
import { can, type Action } from '@phobo/permissions';
import {
  AppError,
  ErrorCodes,
  publicationFingerprint,
  systemContext,
  tenantContext,
  type AuditAction,
  type TenantContext,
} from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import type { RequestActor } from '../auth/auth.types.js';
import { AuditService } from '../audit/audit.service.js';
import { ContentService } from '../content/content.service.js';

const MIN_SCHEDULE_AHEAD_MS = 60_000;
const PUBLICATION_CREATE_SCOPE = 'publication.create';
const FINAL_STATUSES = new Set<PublicationStatus>([
  'published',
  'failed_permanent',
  'needs_review',
  'cancelled',
]);

interface CreateFrozenInput {
  pageId: string;
  contentItemId: string;
  scheduledAt: Date;
  timezone?: string;
  campaignId?: string | null;
  generationId?: string | null;
  actor: RequestActor;
  /** Required on the standalone HTTP endpoint. Durable 24h storage needs a DB contract addition. */
  idempotencyKey?: string;
}

interface TransitionOptions {
  permission: Action;
  from: PublicationStatus[];
  to: PublicationStatus;
  auditAction: string;
  patch: (row: Publication, now: Date) => PublicationPatch;
  emitScheduled?: boolean;
  emitCancelled?: boolean;
}

@Injectable()
export class PublicationService {
  constructor(
    @Inject(ContentService) private readonly content: ContentService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(ctx: TenantContext, actor: RequestActor, query: PublicationListQuery) {
    if (query.from && query.to && query.from > query.to) {
      throw new AppError(ErrorCodes.VALIDATION, '`from` phải nhỏ hơn hoặc bằng `to`', 422);
    }
    const allowed = await this.allowedPageIds(ctx, actor, 'publication.view');
    if (allowed && query.pageId && !allowed.has(query.pageId)) return { data: [], next_cursor: null };
    if (allowed?.size === 0) return { data: [], next_cursor: null };

    const repo = new PublicationRepository(ctx);
    if (!allowed || query.pageId) {
      const page = await repo.list(query);
      return { data: page.data, next_cursor: page.nextCursor };
    }

    // Repository contract only accepts one pageId. Scan tenant pages until a full grant-filtered
    // page is assembled so hidden publications do not create sparse/empty visible pages.
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const data: Publication[] = [];
    let cursor = query.cursor;
    while (data.length < limit) {
      const page = await repo.list({ ...query, cursor, limit });
      for (let index = 0; index < page.data.length; index += 1) {
        const row = page.data[index]!;
        if (!allowed.has(row.facebookPageId)) continue;
        data.push(row);
        if (data.length === limit) {
          const hasMoreRawRows = index < page.data.length - 1 || page.nextCursor !== null;
          return { data, next_cursor: hasMoreRawRows ? row.id : null };
        }
      }
      if (!page.nextCursor) return { data, next_cursor: null };
      cursor = page.nextCursor;
    }
    return { data, next_cursor: null };
  }

  async get(ctx: TenantContext, actor: RequestActor, publicationId: string) {
    const row = await new PublicationRepository(ctx).findById(publicationId);
    if (!row) throw notFound();
    await this.assertPagePermission(ctx, actor, 'publication.view', row.facebookPageId);
    return { data: { ...row, provider_processing: isProviderProcessing(row) } };
  }

  async attempts(ctx: TenantContext, actor: RequestActor, publicationId: string) {
    const publication = await new PublicationRepository(ctx).findById(publicationId);
    if (!publication) throw notFound();
    await this.assertPagePermission(ctx, actor, 'publication.view', publication.facebookPageId);
    return { data: await new PublicationAttemptRepository(ctx).list(publicationId) };
  }

  async createFrozen(ctx: TenantContext, input: CreateFrozenInput, req?: FastifyRequest) {
    const now = new Date();
    const idempotency = input.idempotencyKey
      ? {
          key: input.idempotencyKey,
          requestHash: publicationCreateRequestHash(input),
        }
      : null;
    if (idempotency) {
      const page = await new FacebookPageRepository(ctx).findById(input.pageId);
      if (!page) throw notFound('Không tìm thấy Page');
      await this.assertPagePermission(ctx, input.actor, 'publication.schedule', page.id);
      const existing = await new IdempotencyKeyRepository(ctx).findActive(
        PUBLICATION_CREATE_SCOPE,
        idempotency.key,
        now,
      );
      const replay = replayIdempotent(existing, idempotency.requestHash);
      if (replay !== null) return replay;
    }
    ensureScheduledAt(input.scheduledAt, now);

    const resolved = await this.content.resolveForPage(ctx, input.contentItemId, input.pageId);
    validateFrozenMedia(resolved);

    const renderedPayload = {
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
      pageId: input.pageId,
      contentType: resolved.contentType,
      body: resolved.body,
      link: resolved.link,
      media: resolved.media,
    });

    return withTenantTx(ctx, async (tx) => {
      let idempotencyRepo: IdempotencyKeyRepository | undefined;
      if (idempotency) {
        idempotencyRepo = new IdempotencyKeyRepository(ctx, tx);
        const reservation = await idempotencyRepo.reserve({
          scope: PUBLICATION_CREATE_SCOPE,
          key: idempotency.key,
          requestHash: idempotency.requestHash,
          now,
        });
        if (!reservation.created) {
          const replay = replayIdempotent(reservation.record, idempotency.requestHash);
          if (replay !== null) return replay;
        }
      }

      const page = await new FacebookPageRepository(ctx, tx).findById(input.pageId);
      if (!page) throw notFound('Không tìm thấy Page');
      if (page.status !== 'active') throw conflict('Page không ở trạng thái active');
      if ((page.capabilities as { canPublish?: unknown } | null)?.canPublish !== true) {
        throw conflict('Page chưa có capability can_publish');
      }
      await this.assertPagePermission(ctx, input.actor, 'publication.schedule', page.id, tx);

      const repo = new PublicationRepository(ctx, tx);
      const variant = await new ContentVariantRepository(ctx, tx).findForPage(input.contentItemId, page.id);
      validateVariantOverrides(variant);
      const exactConflicts = await repo.findConflicts(page.id, resolved.versionId, input.scheduledAt, 0);
      const same = exactConflicts.find((row) => row.fingerprint === fingerprint);
      if (same) {
        const response = { data: same };
        if (idempotency && idempotencyRepo) {
          await completeIdempotency(idempotencyRepo, idempotency, response, same.id, now);
        }
        return response;
      }
      if (exactConflicts.length) throw conflict('Đã có publication cùng Page, version và thời điểm');

      const created = await repo.createFrozen({
        campaignId: input.campaignId,
        campaignGenerationId: input.generationId,
        contentItemId: input.contentItemId,
        contentVersionId: resolved.versionId,
        contentVariantId: variant?.id ?? null,
        approvalId: resolved.approvalId,
        facebookPageId: page.id,
        scheduledAt: input.scheduledAt,
        renderedPayload,
        fingerprint,
        createdBy: input.actor.userId,
      });
      await this.emitScheduled(ctx, tx, created);
      await this.audit.record(
        ctx,
        asAuditAction('publication.create'),
        {
          targetId: created.id,
          payload: { publicationId: created.id, from: null, to: 'scheduled' },
        },
        req,
        tx,
      );
      const response = { data: created };
      if (idempotency && idempotencyRepo) {
        await completeIdempotency(idempotencyRepo, idempotency, response, created.id, now);
      }
      return response;
    });
  }

  async reschedule(
    ctx: TenantContext,
    actor: RequestActor,
    publicationId: string,
    scheduledAt: Date,
    req?: FastifyRequest,
  ) {
    ensureScheduledAt(scheduledAt, new Date());
    return this.transition(ctx, actor, publicationId, req, {
      permission: 'publication.reschedule',
      from: ['scheduled', 'failed_retryable'],
      to: 'scheduled',
      auditAction: 'publication.reschedule',
      patch: (row) => ({
        scheduledAt,
        generation: row.generation + 1,
        nextRetryAt: null,
        lastErrorClass: null,
        lastErrorMessage: null,
        needsReviewReason: null,
      }),
      emitScheduled: true,
    });
  }

  async pause(ctx: TenantContext, actor: RequestActor, publicationId: string, req?: FastifyRequest) {
    return this.transition(ctx, actor, publicationId, req, {
      permission: 'publication.pause',
      from: ['scheduled'],
      to: 'scheduled',
      auditAction: 'publication.pause',
      patch: (_row, now) => ({ pausedAt: now }),
    });
  }

  async resume(ctx: TenantContext, actor: RequestActor, publicationId: string, req?: FastifyRequest) {
    return this.transition(ctx, actor, publicationId, req, {
      permission: 'publication.pause',
      from: ['scheduled'],
      to: 'scheduled',
      auditAction: 'publication.resume',
      patch: () => ({ pausedAt: null }),
    });
  }

  async cancel(ctx: TenantContext, actor: RequestActor, publicationId: string, req?: FastifyRequest) {
    return this.transition(ctx, actor, publicationId, req, {
      permission: 'publication.cancel',
      from: ['scheduled', 'failed_retryable', 'needs_review'],
      to: 'cancelled',
      auditAction: 'publication.cancel',
      patch: (_row, now) => ({ cancelledAt: now }),
      emitCancelled: true,
    });
  }

  async retry(ctx: TenantContext, actor: RequestActor, publicationId: string, req?: FastifyRequest) {
    return this.transition(ctx, actor, publicationId, req, {
      permission: 'publication.schedule',
      from: ['failed_retryable'],
      to: 'scheduled',
      auditAction: 'publication.retry',
      patch: (row, now) => ({
        scheduledAt: now,
        generation: row.generation + 1,
        nextRetryAt: null,
        pausedAt: null,
        lastErrorClass: null,
        lastErrorMessage: null,
      }),
      emitScheduled: true,
    });
  }

  async retryAnyway(ctx: TenantContext, actor: RequestActor, publicationId: string, req?: FastifyRequest) {
    const result = await this.transition(ctx, actor, publicationId, req, {
      permission: 'publication.retry_anyway',
      from: ['needs_review'],
      to: 'scheduled',
      auditAction: 'publication.retry_anyway',
      patch: (row, now) => ({
        scheduledAt: now,
        generation: row.generation + 1,
        nextRetryAt: null,
        pausedAt: null,
        needsReviewReason: null,
        lastErrorClass: null,
        lastErrorMessage: null,
      }),
      emitScheduled: true,
    });
    return { ...result, warning: 'MAY_DUPLICATE' as const };
  }

  async onPublicationFinal(publicationId: string): Promise<void> {
    const publication = await new PublicationSystemRepository(
      systemContext('publication-final-campaign'),
    ).findById(publicationId);
    if (!publication?.campaignId) return;
    await completeCampaignIfReady(tenantContext(publication.organizationId, null), publication.campaignId);
  }

  private async transition(
    ctx: TenantContext,
    actor: RequestActor,
    publicationId: string,
    req: FastifyRequest | undefined,
    options: TransitionOptions,
  ) {
    const result = await withTenantTx(ctx, async (tx) => {
      const repo = new PublicationRepository(ctx, tx);
      const current = await repo.findById(publicationId);
      if (!current) throw notFound();
      await this.assertPagePermission(ctx, actor, options.permission, current.facebookPageId, tx);
      if (!options.from.includes(current.status)) throw invalidTransition(current.status, options.from);

      const now = new Date();
      const changed = await repo.transition(
        publicationId,
        options.from,
        options.to,
        options.patch(current, now),
      );
      if (!changed) {
        const latest = await repo.findById(publicationId);
        throw invalidTransition(latest?.status ?? current.status, options.from);
      }
      const updated = await repo.findById(publicationId);
      if (!updated) throw notFound();

      await this.audit.record(
        ctx,
        asAuditAction(options.auditAction),
        {
          targetId: updated.id,
          payload: { publicationId: updated.id, from: current.status, to: options.to },
        },
        req,
        tx,
      );
      if (options.emitScheduled) await this.emitScheduled(ctx, tx, updated);
      if (options.emitCancelled) {
        await new DomainEventRepository(ctx, tx).append(
          {
            type: 'publication.cancelled',
            aggregateType: 'publication',
            aggregateId: updated.id,
            payload: {
              publicationId: updated.id,
              pageId: updated.facebookPageId,
              from: current.status,
              to: 'cancelled',
            },
          },
          ['notify'],
        );
      }
      return { data: updated };
    });
    if (FINAL_STATUSES.has(result.data.status)) await this.onPublicationFinal(result.data.id);
    return result;
  }

  private async emitScheduled(ctx: TenantContext, tx: TenantDb, publication: Publication): Promise<void> {
    await new DomainEventRepository(ctx, tx).append(
      {
        type: 'publication.scheduled',
        aggregateType: 'publication',
        aggregateId: publication.id,
        payload: {
          publicationId: publication.id,
          pageId: publication.facebookPageId,
          scheduledAt: publication.scheduledAt.toISOString(),
          generation: publication.generation,
        },
      },
      ['notify'],
    );
  }

  private async allowedPageIds(
    ctx: TenantContext,
    actor: RequestActor,
    action: Action,
    tx?: TenantDb,
  ): Promise<Set<string> | undefined> {
    if (actor.role === 'owner' || actor.role === 'admin') return undefined;
    actor.pageGrants ??= await new PageGrantRepository(ctx, tx).mapForUser(actor.userId);
    return new Set(
      [...actor.pageGrants.entries()]
        .filter(([pageId]) => can(actor, action, { pageId }))
        .map(([pageId]) => pageId),
    );
  }

  private async assertPagePermission(
    ctx: TenantContext,
    actor: RequestActor,
    action: Action,
    pageId: string,
    tx?: TenantDb,
  ): Promise<void> {
    if (actor.role !== 'owner' && actor.role !== 'admin') {
      actor.pageGrants ??= await new PageGrantRepository(ctx, tx).mapForUser(actor.userId);
    }
    if (!can(actor, action, { pageId })) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền thực hiện thao tác này', 403, { action });
    }
  }
}

function ensureScheduledAt(scheduledAt: Date, now: Date): void {
  if (
    !Number.isFinite(scheduledAt.getTime()) ||
    scheduledAt.getTime() < now.getTime() + MIN_SCHEDULE_AHEAD_MS
  ) {
    throw new AppError(ErrorCodes.VALIDATION, 'scheduled_at phải cách hiện tại ít nhất 1 phút', 422);
  }
}

function notFound(message = 'Không tìm thấy publication'): AppError {
  return new AppError(ErrorCodes.NOT_FOUND, message, 404);
}

function conflict(message: string): AppError {
  return new AppError(ErrorCodes.CONFLICT, message, 409);
}

function invalidTransition(from: PublicationStatus, allowed: PublicationStatus[]): AppError {
  return new AppError(
    'INVALID_TRANSITION' as never,
    'Trạng thái publication không cho phép thao tác này',
    409,
    {
      from,
      allowed,
    },
  );
}

function validateFrozenMedia(resolved: Awaited<ReturnType<ContentService['resolveForPage']>>): void {
  if (!['video', 'reel', 'story'].includes(resolved.contentType)) return;

  const fields: Array<{ field: string; message: string }> = [];
  if (resolved.link !== null && resolved.link !== undefined && resolved.link.trim()) {
    fields.push({ field: 'link', message: `${resolved.contentType} không hỗ trợ link` });
  }

  const media = resolved.media;
  if (media.length !== 1) {
    fields.push({ field: 'media', message: 'Cần đúng 1 media' });
  } else {
    const item = media[0]!;
    if (item.status !== 'ready') {
      fields.push({ field: 'media', message: 'Media phải ở trạng thái ready' });
    }
    if ((resolved.contentType === 'video' || resolved.contentType === 'reel') && item.kind !== 'video') {
      fields.push({ field: 'media', message: 'Sai loại media cho content_type' });
    }
    if (resolved.contentType === 'story' && item.kind !== 'video' && item.kind !== 'image') {
      fields.push({ field: 'media', message: 'Story chỉ nhận image hoặc video' });
    }
    if (resolved.contentType === 'reel' && item.durationMs !== null && item.durationMs > 90_000) {
      fields.push({ field: 'media', message: 'Reel tối đa 90 giây' });
    }
  }

  if (fields.length) {
    throw new AppError(ErrorCodes.VALIDATION, 'Media không hợp lệ để tạo publication', 422, { fields });
  }
}

function isProviderProcessing(row: Publication): boolean {
  if (row.status !== 'published' || row.providerPermalink !== null) return false;
  const payload = row.renderedPayload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const contentType = (payload as { content_type?: unknown }).content_type;
  return contentType === 'video' || contentType === 'reel' || contentType === 'story';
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
    if (!valid)
      fields.push({ field: 'link_override', message: 'link_override phải là URL http/https hợp lệ' });
  }
  if (fields.length) {
    throw new AppError(ErrorCodes.VALIDATION, 'Variant không hợp lệ để tạo publication', 422, { fields });
  }
}

function publicationCreateRequestHash(input: CreateFrozenInput): string {
  const canonical = JSON.stringify({
    page_id: input.pageId,
    content_item_id: input.contentItemId,
    scheduled_at: input.scheduledAt.toISOString(),
    timezone: input.timezone ?? '',
    campaign_id: input.campaignId ?? null,
    generation_id: input.generationId ?? null,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function replayIdempotent(
  record: Awaited<ReturnType<IdempotencyKeyRepository['findActive']>>,
  requestHash: string,
): unknown | null {
  if (!record) return null;
  if (record.requestHash !== requestHash) {
    throw new AppError(
      'IDEMPOTENCY_CONFLICT' as never,
      'Idempotency-Key đã được dùng cho request khác',
      409,
      { scope: PUBLICATION_CREATE_SCOPE },
    );
  }
  if (record.completedAt && record.responseBody !== null) return record.responseBody;
  throw new AppError(
    'IDEMPOTENCY_CONFLICT' as never,
    'Request với Idempotency-Key này đang được xử lý',
    409,
    { scope: PUBLICATION_CREATE_SCOPE, state: 'in_progress' },
  );
}

async function completeIdempotency(
  repo: IdempotencyKeyRepository,
  idempotency: { key: string; requestHash: string },
  response: unknown,
  resourceId: string,
  now: Date,
): Promise<void> {
  const completed = await repo.complete({
    scope: PUBLICATION_CREATE_SCOPE,
    key: idempotency.key,
    requestHash: idempotency.requestHash,
    responseStatus: 201,
    responseBody: JSON.parse(JSON.stringify(response)),
    resourceId,
    now,
  });
  if (!completed) {
    throw new AppError('IDEMPOTENCY_CONFLICT' as never, 'Không thể hoàn tất Idempotency-Key', 409, {
      scope: PUBLICATION_CREATE_SCOPE,
    });
  }
}

function asAuditAction(action: string): AuditAction {
  return action as AuditAction;
}
