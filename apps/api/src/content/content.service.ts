import { Inject, Injectable } from '@nestjs/common';
import {
  ApprovalRepository,
  BrandRepository,
  ContentItemRepository,
  ContentVariantRepository,
  ContentVersionRepository,
  DomainEventRepository,
  FacebookPageRepository,
  MediaAssetRepository,
  PageGrantRepository,
  withTenantTx,
  type ContentItemListQuery,
  type MediaAsset,
  type TenantDb,
} from '@phobo/database';
import {
  AppError,
  ContentNotApprovedError,
  ErrorCodes,
  validateContentPayload,
  type ContentTypeValue,
  type MediaModeValue,
  type TenantContext,
} from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import type { RequestActor } from '../auth/auth.types.js';
import { AuditService } from '../audit/audit.service.js';

interface VersionInput {
  body?: string | null;
  linkUrl?: string | null;
  seedComments?: string[];
  mediaIds?: string[];
  changeNote?: string | null;
}

interface CreateInput extends VersionInput {
  title: string;
  brandId?: string | null;
  contentType: ContentTypeValue;
}

interface VariantInput {
  bodyOverride?: string | null;
  linkOverride?: string | null;
  mediaMode: MediaModeValue;
  mediaIds?: string[];
}

@Injectable()
export class ContentService {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  async list(ctx: TenantContext, query: ContentItemListQuery) {
    const page = await new ContentItemRepository(ctx).list(query);
    return { data: page.data, next_cursor: page.nextCursor };
  }

  async get(ctx: TenantContext, itemId: string) {
    const item = await new ContentItemRepository(ctx).findById(itemId);
    if (!item) throw notFound();
    const [versions, approvals] = await Promise.all([
      new ContentVersionRepository(ctx).listByItem(itemId),
      new ApprovalRepository(ctx).listByItem(itemId),
    ]);
    return { data: jsonSafe({ ...item, versions, approvals }) };
  }

  async create(ctx: TenantContext, actor: RequestActor, input: CreateInput, req: FastifyRequest) {
    return withTenantTx(ctx, async (tx) => {
      if (input.brandId && !(await new BrandRepository(ctx, tx).findById(input.brandId))) {
        throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy brand', 404);
      }
      const media = await this.resolveMedia(ctx, tx, input.mediaIds ?? []);
      this.validate(input.contentType, input, media);
      const items = new ContentItemRepository(ctx, tx);
      const item = await items.create({
        brandId: input.brandId,
        title: input.title,
        contentType: input.contentType,
        createdBy: actor.userId,
      });
      const version = await new ContentVersionRepository(ctx, tx).createVersion({
        contentItemId: item.id,
        body: input.body,
        linkUrl: input.linkUrl,
        seedComments: input.seedComments,
        changeNote: input.changeNote,
        createdBy: actor.userId,
        mediaIds: input.mediaIds,
      });
      await items.setCurrentVersion(item.id, version.id, 'draft');
      await this.audit.record(
        ctx,
        'content.create',
        { targetId: item.id, payload: { itemId: item.id, versionId: version.id } },
        req,
        tx,
      );
      return this.getInTx(ctx, tx, item.id);
    });
  }

  async createVersion(
    ctx: TenantContext,
    actor: RequestActor,
    itemId: string,
    input: VersionInput,
    req: FastifyRequest,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const items = new ContentItemRepository(ctx, tx);
      const item = await items.findById(itemId);
      if (!item) throw notFound();
      if (item.status === 'archived') throw conflict('Nội dung đã archive');
      const media = await this.resolveMedia(ctx, tx, input.mediaIds ?? []);
      this.validate(item.contentType, input, media);
      const version = await new ContentVersionRepository(ctx, tx).createVersion({
        contentItemId: item.id,
        body: input.body,
        linkUrl: input.linkUrl,
        seedComments: input.seedComments,
        changeNote: input.changeNote,
        createdBy: actor.userId,
        mediaIds: input.mediaIds,
      });
      await items.setCurrentVersion(item.id, version.id, 'draft');
      await this.audit.record(
        ctx,
        'content.version_created',
        {
          targetId: item.id,
          payload: {
            itemId: item.id,
            versionId: version.id,
            versionNo: version.versionNo,
            fromStatus: item.status,
          },
        },
        req,
        tx,
      );
      return { data: jsonSafe(version) };
    });
  }

  async listVersions(ctx: TenantContext, itemId: string) {
    if (!(await new ContentItemRepository(ctx).findById(itemId))) throw notFound();
    return { data: jsonSafe(await new ContentVersionRepository(ctx).listByItem(itemId)) };
  }

  async upsertVariant(
    ctx: TenantContext,
    actor: RequestActor,
    itemId: string,
    pageId: string,
    input: VariantInput,
    req: FastifyRequest,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const items = new ContentItemRepository(ctx, tx);
      const item = await items.findById(itemId);
      if (!item) throw notFound();
      if (item.status === 'archived') throw conflict('Nội dung đã archive');
      const page = await new FacebookPageRepository(ctx, tx).findById(pageId);
      if (!page || page.status !== 'active')
        throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy Page active', 404);
      if (input.mediaMode === 'override') {
        const media = await this.resolveMedia(ctx, tx, input.mediaIds ?? []);
        this.validate(
          item.contentType,
          {
            body: input.bodyOverride ?? item.currentVersion?.body,
            linkUrl: input.linkOverride ?? item.currentVersion?.linkUrl,
            seedComments: item.currentVersion?.seedComments,
          },
          media,
        );
      }
      const variant = await new ContentVariantRepository(ctx, tx).upsertForPage({
        contentItemId: item.id,
        facebookPageId: page.id,
        bodyOverride: input.bodyOverride,
        linkOverride: input.linkOverride,
        mediaMode: input.mediaMode,
        mediaIds: input.mediaIds,
        createdBy: actor.userId,
      });
      if (item.status === 'approved' || item.status === 'pending_approval') {
        await items.setStatus(item.id, 'draft');
      }
      await this.audit.record(
        ctx,
        'content.variant_update',
        { targetId: item.id, payload: { itemId: item.id, pageId: page.id, fromStatus: item.status } },
        req,
        tx,
      );
      return { data: jsonSafe(variant) };
    });
  }

  async submit(ctx: TenantContext, actor: RequestActor, itemId: string, req: FastifyRequest) {
    return withTenantTx(ctx, async (tx) => {
      const items = new ContentItemRepository(ctx, tx);
      const item = await items.findById(itemId);
      if (!item) throw notFound();
      if (item.status !== 'draft' || !item.currentVersionId) throw conflict('Chỉ draft mới được gửi duyệt');
      await items.setStatus(item.id, 'pending_approval');
      await new DomainEventRepository(ctx, tx).append(
        {
          type: 'content.submitted',
          aggregateType: 'content',
          aggregateId: item.id,
          payload: { itemId: item.id, versionId: item.currentVersionId, actorUserId: actor.userId },
        },
        ['notify'],
      );
      await this.audit.record(
        ctx,
        'content.submit',
        { targetId: item.id, payload: { itemId: item.id, versionId: item.currentVersionId } },
        req,
        tx,
      );
      return { data: jsonSafe(await items.findById(item.id)) };
    });
  }

  async approve(
    ctx: TenantContext,
    actor: RequestActor,
    itemId: string,
    versionId: string,
    req: FastifyRequest,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const items = new ContentItemRepository(ctx, tx);
      const item = await items.findById(itemId);
      if (!item) throw notFound();
      this.ensureCurrent(item.currentVersionId, versionId);
      if (item.status !== 'pending_approval') throw conflict('Nội dung chưa ở trạng thái chờ duyệt');
      const version = await new ContentVersionRepository(ctx, tx).findById(versionId);
      if (!version) throw notFound();
      if (version.createdBy === actor.userId && actor.role !== 'owner' && actor.role !== 'admin') {
        throw new AppError(ErrorCodes.SELF_APPROVAL, 'Người tạo version không được tự duyệt', 403);
      }
      if (actor.role === 'manager') {
        const grants = await new PageGrantRepository(ctx, tx).mapForUser(actor.userId);
        if (![...grants.values()].some((permissions) => permissions.has('approve'))) {
          throw new AppError(ErrorCodes.FORBIDDEN, 'Manager cần ít nhất một grant approve', 403);
        }
      }
      const approval = await new ApprovalRepository(ctx, tx).create({
        contentItemId: item.id,
        contentVersionId: version.id,
        decision: 'approved',
        decidedBy: actor.userId,
      });
      await items.setStatus(item.id, 'approved');
      await new DomainEventRepository(ctx, tx).append(
        {
          type: 'content.approved',
          aggregateType: 'content',
          aggregateId: item.id,
          payload: { itemId: item.id, versionId: version.id, actorUserId: actor.userId },
        },
        ['notify'],
      );
      await this.audit.record(
        ctx,
        'content.approve',
        { targetId: item.id, payload: { itemId: item.id, versionId: version.id } },
        req,
        tx,
      );
      return { data: jsonSafe({ item: await items.findById(item.id), approval }) };
    });
  }

  async reject(
    ctx: TenantContext,
    actor: RequestActor,
    itemId: string,
    versionId: string,
    note: string,
    req: FastifyRequest,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const items = new ContentItemRepository(ctx, tx);
      const item = await items.findById(itemId);
      if (!item) throw notFound();
      this.ensureCurrent(item.currentVersionId, versionId);
      if (item.status !== 'pending_approval') throw conflict('Nội dung chưa ở trạng thái chờ duyệt');
      if (!(await new ContentVersionRepository(ctx, tx).findById(versionId))) throw notFound();
      if (actor.role === 'manager') {
        const grants = await new PageGrantRepository(ctx, tx).mapForUser(actor.userId);
        if (![...grants.values()].some((permissions) => permissions.has('approve'))) {
          throw new AppError(ErrorCodes.FORBIDDEN, 'Manager cần ít nhất một grant approve', 403);
        }
      }
      const approval = await new ApprovalRepository(ctx, tx).create({
        contentItemId: item.id,
        contentVersionId: versionId,
        decision: 'rejected',
        note,
        decidedBy: actor.userId,
      });
      await items.setStatus(item.id, 'rejected');
      await new DomainEventRepository(ctx, tx).append(
        {
          type: 'content.rejected',
          aggregateType: 'content',
          aggregateId: item.id,
          payload: { itemId: item.id, versionId, actorUserId: actor.userId },
        },
        ['notify'],
      );
      await this.audit.record(
        ctx,
        'content.reject',
        { targetId: item.id, payload: { itemId: item.id, versionId } },
        req,
        tx,
      );
      return { data: jsonSafe({ item: await items.findById(item.id), approval }) };
    });
  }

  async archive(ctx: TenantContext, itemId: string, req: FastifyRequest) {
    return withTenantTx(ctx, async (tx) => {
      const items = new ContentItemRepository(ctx, tx);
      const item = await items.findById(itemId);
      if (!item) throw notFound();
      // TODO(PUBLISH-01): chặn archive khi publication scheduled/queued/processing tham chiếu item.
      const archived = await items.archive(item.id);
      await this.audit.record(
        ctx,
        'content.archive',
        { targetId: item.id, payload: { itemId: item.id } },
        req,
        tx,
      );
      return { data: jsonSafe(archived) };
    });
  }

  async resolveForPage(ctx: TenantContext, itemId: string, pageId: string) {
    const item = await new ContentItemRepository(ctx).findById(itemId);
    if (!item || item.status !== 'approved' || !item.currentVersion)
      throw new ContentNotApprovedError(itemId);
    const approval = await new ApprovalRepository(ctx).latestForVersion(item.currentVersion.id);
    if (!approval || approval.decision !== 'approved') throw new ContentNotApprovedError(itemId);
    const variant = await new ContentVariantRepository(ctx).findForPage(item.id, pageId);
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
        durationMs: media.durationMs,
      })),
      seedComments: item.currentVersion.seedComments,
    };
  }

  private async getInTx(ctx: TenantContext, tx: TenantDb, itemId: string) {
    const item = await new ContentItemRepository(ctx, tx).findById(itemId);
    if (!item) throw notFound();
    return { data: jsonSafe(item) };
  }

  private async resolveMedia(ctx: TenantContext, tx: TenantDb, mediaIds: string[]): Promise<MediaAsset[]> {
    const repo = new MediaAssetRepository(ctx, tx);
    const unique = [...new Set(mediaIds)];
    if (unique.length !== mediaIds.length) {
      throw new AppError(ErrorCodes.VALIDATION, 'media_ids không được trùng', 422);
    }
    const rows = await Promise.all(unique.map((id) => repo.findById(id)));
    if (rows.some((row) => !row)) throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy media', 404);
    return rows as MediaAsset[];
  }

  private validate(contentType: ContentTypeValue, input: VersionInput, media: MediaAsset[]) {
    const issues = validateContentPayload(contentType, {
      body: input.body,
      linkUrl: input.linkUrl,
      seedComments: input.seedComments,
      media: media.map((row) => ({
        id: row.id,
        // Page stories accept either a photo or a video. The shared V1 validator treats
        // every non-photo type as video-only, so normalize story media here while preserving
        // its ready-state/count checks.
        kind: contentType === 'story' ? 'video' : row.kind,
        status: row.status,
      })),
    });
    if (issues.length) {
      throw new AppError(ErrorCodes.VALIDATION, 'Nội dung không hợp lệ', 422, { fields: issues });
    }
  }

  private ensureCurrent(currentVersionId: string | null, versionId: string) {
    if (!currentVersionId || currentVersionId !== versionId) {
      throw new AppError(ErrorCodes.STALE_VERSION, 'version_id không còn là current version', 409);
    }
  }
}

function notFound() {
  return new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy nội dung', 404);
}

function conflict(message: string) {
  return new AppError(ErrorCodes.CONFLICT, message, 409);
}

function jsonSafe(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, jsonSafe(child)]));
  }
  return value;
}
