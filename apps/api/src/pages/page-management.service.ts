import { Inject, Injectable } from '@nestjs/common';
import {
  BrandRepository,
  DomainEventRepository,
  FacebookPageRepository,
  MetaConnectionRepository,
  PageGroupRepository,
  PageTagRepository,
  withTenantTx,
} from '@phobo/database';
import { MetaApiError, type MetaAdapter, type PageCapabilities } from '@phobo/meta-adapter';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import { AuditService } from '../audit/audit.service.js';
import { META_ADAPTER } from '../meta/meta.tokens.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { markConnectionNeedsReconnect } from '../meta/connection-health.js';
import { enrichPages, type PageListQuery, type PageRequestMeta } from './pages.service.js';
import { buildPagesCsv } from './pages-csv.js';

@Injectable()
export class PageManagementService {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SecretsService) private readonly secrets: SecretsService,
    @Inject(META_ADAPTER) private readonly adapter: MetaAdapter,
  ) {}

  async patchPage(
    ctx: TenantContext,
    id: string,
    patch: { brandId?: string | null; archived?: boolean },
    meta: PageRequestMeta,
  ) {
    const updated = await withTenantTx(ctx, async (tx) => {
      const pages = new FacebookPageRepository(ctx, tx);
      const before = await pages.findById(id);
      if (!before) throw missingPage();
      if (patch.brandId && !(await new BrandRepository(ctx, tx).findById(patch.brandId))) {
        throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy thương hiệu', 404);
      }
      const changedKeys: string[] = [];
      if (patch.brandId !== undefined && patch.brandId !== before.brandId) changedKeys.push('brand_id');
      if (patch.archived === true) changedKeys.push('archived');
      if (changedKeys.length === 0) return before;
      const row =
        patch.archived === true
          ? await pages.archive(id)
          : await pages.update(id, { brandId: patch.brandId });
      if (!row) throw missingPage();
      await this.audit.record(
        ctx,
        'page.update',
        { targetId: id, payload: { pageId: id, changedKeys } },
        toAuditMeta(meta),
        tx,
      );
      return row;
    });
    return { data: (await enrichPages(new FacebookPageRepository(ctx), [updated]))[0] };
  }

  async groups(ctx: TenantContext) {
    return { data: await new PageGroupRepository(ctx).list() };
  }

  async createGroup(ctx: TenantContext, input: { name: string; sortOrder?: number }, meta: PageRequestMeta) {
    return withTenantTx(ctx, async (tx) => {
      const row = await new PageGroupRepository(ctx, tx).create(input);
      await this.audit.record(
        ctx,
        'page.group.update',
        { targetId: row.id, payload: { groupId: row.id, action: 'create' } },
        toAuditMeta(meta),
        tx,
      );
      return { data: row };
    });
  }

  async patchGroup(
    ctx: TenantContext,
    id: string,
    input: { name?: string; sortOrder?: number },
    meta: PageRequestMeta,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const row = await new PageGroupRepository(ctx, tx).update(id, input);
      if (!row) throw missingGroup();
      await this.audit.record(
        ctx,
        'page.group.update',
        { targetId: id, payload: { groupId: id, action: 'update' } },
        toAuditMeta(meta),
        tx,
      );
      return { data: row };
    });
  }

  async deleteGroup(ctx: TenantContext, id: string, meta: PageRequestMeta) {
    return withTenantTx(ctx, async (tx) => {
      if (!(await new PageGroupRepository(ctx, tx).delete(id))) throw missingGroup();
      await this.audit.record(
        ctx,
        'page.group.update',
        { targetId: id, payload: { groupId: id, action: 'delete' } },
        toAuditMeta(meta),
        tx,
      );
      return { ok: true };
    });
  }

  async replaceGroupMembers(ctx: TenantContext, groupId: string, pageIds: string[], meta: PageRequestMeta) {
    return withTenantTx(ctx, async (tx) => {
      const updated = await new PageGroupRepository(ctx, tx).replaceMembers(groupId, pageIds);
      if (!updated) throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy nhóm hoặc Page', 404);
      await this.audit.record(
        ctx,
        'page.group.update',
        { targetId: groupId, payload: { groupId, action: 'replace_members', count: updated.length } },
        toAuditMeta(meta),
        tx,
      );
      return { page_ids: updated };
    });
  }

  async tags(ctx: TenantContext) {
    return { data: await new PageTagRepository(ctx).list() };
  }

  async createTag(ctx: TenantContext, name: string, meta: PageRequestMeta) {
    return withTenantTx(ctx, async (tx) => {
      const row = await new PageTagRepository(ctx, tx).create(name);
      await this.audit.record(
        ctx,
        'page.tag.update',
        { targetId: row.id, payload: { tagId: row.id, action: 'create' } },
        toAuditMeta(meta),
        tx,
      );
      return { data: row };
    });
  }

  async deleteTag(ctx: TenantContext, id: string, meta: PageRequestMeta) {
    return withTenantTx(ctx, async (tx) => {
      if (!(await new PageTagRepository(ctx, tx).delete(id))) throw missingTag();
      await this.audit.record(
        ctx,
        'page.tag.update',
        { targetId: id, payload: { tagId: id, action: 'delete' } },
        toAuditMeta(meta),
        tx,
      );
      return { ok: true };
    });
  }

  async replacePageTags(ctx: TenantContext, pageId: string, tagIds: string[], meta: PageRequestMeta) {
    return withTenantTx(ctx, async (tx) => {
      const updated = await new PageTagRepository(ctx, tx).replaceTagsForPage(pageId, tagIds);
      if (!updated) throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy Page hoặc nhãn', 404);
      await this.audit.record(
        ctx,
        'page.tag.update',
        { targetId: pageId, payload: { pageId, action: 'replace_links', count: updated.length } },
        toAuditMeta(meta),
        tx,
      );
      return { tag_ids: updated };
    });
  }

  async recheck(ctx: TenantContext, id: string, meta: PageRequestMeta) {
    const pages = new FacebookPageRepository(ctx);
    const row = await pages.findById(id);
    if (!row) throw missingPage();
    const connection = await new MetaConnectionRepository(ctx).findById(row.metaConnectionId);
    if (!connection || connection.status !== 'active' || !connection.userTokenEnc) {
      throw new AppError(ErrorCodes.META_PERMISSION, 'Kết nối Meta cần được kết nối lại', 502);
    }
    const userToken = await this.secrets.reveal(ctx, connection.userTokenEnc, {
      resourceType: 'meta_connections',
      resourceId: connection.id,
      aadField: 'user_token',
      capability: 'meta.refresh_capabilities',
    });
    let capabilities: PageCapabilities;
    try {
      capabilities = await this.adapter.checkCapabilities(
        userToken,
        row.providerPageId,
        AbortSignal.timeout(8_000),
      );
    } catch (error) {
      if (error instanceof MetaApiError && error.message === 'META_NOT_CONFIGURED') {
        throw new AppError(ErrorCodes.META_UNAVAILABLE, 'META_NOT_CONFIGURED', 503);
      }
      if (error instanceof MetaApiError && (error.code === 190 || error.kind === 'PERMISSION')) {
        await withTenantTx(ctx, async (tx) => {
          await markConnectionNeedsReconnect(ctx, tx, row.metaConnectionId, {
            pageId: id,
            pageStatus: error.code === 190 ? 'disconnected' : 'limited',
            lastError: error.code === 190 ? 'token_190' : 'permission',
          });
        });
        throw new AppError(
          ErrorCodes.META_PERMISSION,
          error.code === 190
            ? 'Page token hết hạn; cần kết nối lại'
            : 'Meta từ chối quyền Page; cần kết nối lại',
          502,
        );
      }
      throw new AppError(
        error instanceof MetaApiError && error.kind === 'PERMISSION'
          ? ErrorCodes.META_PERMISSION
          : ErrorCodes.META_UNAVAILABLE,
        'Không thể kiểm tra quyền Page trên Meta',
        502,
      );
    }
    const before = relevantCapabilities(row.capabilities);
    const after = relevantCapabilities(capabilities);
    const changed = JSON.stringify(before) !== JSON.stringify(after);
    await withTenantTx(ctx, async (tx) => {
      await new FacebookPageRepository(ctx, tx).update(id, {
        capabilities,
        capabilityCheckedAt: new Date(capabilities.checkedAt),
        status: 'active',
      });
      if (changed) {
        await new DomainEventRepository(ctx, tx).append(
          {
            type: 'page.capability_changed',
            aggregateType: 'facebook_page',
            aggregateId: id,
            payload: { pageId: id, before, after },
          },
          ['notify'],
        );
      }
      await this.audit.record(
        ctx,
        'page.capability_recheck',
        { targetId: id, payload: { pageId: id, changed, before, after } },
        toAuditMeta(meta),
        tx,
      );
    });
    return { data: capabilities, changed };
  }

  async exportCsv(
    ctx: TenantContext,
    pageIds: string[] | undefined,
    query: Omit<PageListQuery, 'cursor' | 'limit'>,
  ): Promise<string> {
    if (pageIds?.length === 0) return buildPagesCsv([]);
    const repo = new FacebookPageRepository(ctx);
    const rows = await repo.exportRows({ ...query, ids: pageIds });
    const enriched = await enrichPages(repo, rows);
    return buildPagesCsv(enriched);
  }
}

function relevantCapabilities(value: unknown) {
  const capabilities = (value ?? {}) as Partial<PageCapabilities>;
  return {
    canPublish: capabilities.canPublish === true,
    canReadInsights: capabilities.canReadInsights === true,
    canManageEngagement: capabilities.canManageEngagement === true,
  };
}

function toAuditMeta(meta: PageRequestMeta) {
  return { ip: meta.ip ?? '', userAgent: meta.userAgent ?? null, requestId: meta.requestId };
}

function missingPage() {
  return new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy Page', 404);
}

function missingGroup() {
  return new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy nhóm Page', 404);
}

function missingTag() {
  return new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy nhãn Page', 404);
}
