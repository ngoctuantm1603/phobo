import { Inject, Injectable } from '@nestjs/common';
import {
  FacebookPageRepository,
  MembershipRepository,
  PageGrantRepository,
  withTenantTx,
  type FacebookPageStatus,
  type PageGrantPermission,
} from '@phobo/database';
import type { Role } from '@phobo/permissions';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import { AuditService } from '../audit/audit.service.js';
import type { RequestActor } from '../auth/auth.types.js';

export interface PageListQuery {
  cursor?: string;
  limit?: number;
  status?: FacebookPageStatus;
  groupId?: string;
  tagId?: string;
  brandId?: string;
  q?: string;
}

export interface ReplaceGrantInput {
  membershipId: string;
  permissions: PageGrantPermission[];
}

export interface PageRequestMeta {
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string;
}

@Injectable()
export class PagesService {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  async list(ctx: TenantContext, actor: RequestActor, query: PageListQuery) {
    let ids: string[] | undefined;
    if (!hasFullPageList(actor.role)) {
      actor.pageGrants ??= await new PageGrantRepository(ctx).mapForUser(actor.userId);
      ids = [...actor.pageGrants.entries()]
        .filter(([, permissions]) => permissions.has('view'))
        .map(([pageId]) => pageId);
      if (ids.length === 0) return { data: [], next_cursor: null };
    }
    const repo = new FacebookPageRepository(ctx);
    const page = await repo.list({ ...query, ids });
    return { data: await enrichPages(repo, page.data), next_cursor: page.nextCursor };
  }

  async get(ctx: TenantContext, id: string, actor?: RequestActor) {
    const row = await new FacebookPageRepository(ctx).findById(id);
    if (!row) throw notFound('Không tìm thấy Page');
    const [result] = await enrichPages(new FacebookPageRepository(ctx), [row]);
    if (!actor) return result;
    actor.pageGrants ??= await new PageGrantRepository(ctx).mapForUser(actor.userId);
    return { ...result, my_grants: [...(actor.pageGrants.get(id) ?? [])] };
  }

  async allowedIds(ctx: TenantContext, actor: RequestActor): Promise<string[] | undefined> {
    if (hasFullPageList(actor.role)) return undefined;
    actor.pageGrants ??= await new PageGrantRepository(ctx).mapForUser(actor.userId);
    return [...actor.pageGrants.entries()]
      .filter(([, permissions]) => permissions.has('view'))
      .map(([pageId]) => pageId);
  }

  async listGrants(ctx: TenantContext, id: string) {
    if (!(await new FacebookPageRepository(ctx).findById(id))) throw notFound('Không tìm thấy Page');
    const rows = await new PageGrantRepository(ctx).listForPage(id);
    return {
      data: rows.map((row) => ({
        id: row.id,
        membership_id: row.membershipId,
        permissions: row.permissions,
        granted_by: row.grantedBy,
        created_at: row.createdAt,
        updated_at: row.updatedAt,
      })),
    };
  }

  async replaceGrants(
    ctx: TenantContext,
    actor: RequestActor,
    pageId: string,
    grants: ReplaceGrantInput[],
    meta: PageRequestMeta,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const pages = new FacebookPageRepository(ctx, tx);
      if (!(await pages.findById(pageId))) throw notFound('Không tìm thấy Page');

      const memberships = new MembershipRepository(ctx, tx);
      for (const grant of grants) {
        const membership = await memberships.findById(grant.membershipId);
        if (!membership || membership.disabledAt || !membership.acceptedAt) {
          throw notFound('Không tìm thấy thành viên đang hoạt động');
        }
      }

      const pageGrants = new PageGrantRepository(ctx, tx);
      const before = await pageGrants.listForPage(pageId);
      const replaced = await pageGrants.replaceForPage(pageId, grants, actor.userId);
      const changes = diffGrants(before, replaced);

      await this.audit.record(
        ctx,
        'page.grant.update',
        { actorUserId: actor.userId, targetId: pageId, payload: { pageId, changes } },
        { ip: meta.ip ?? null, userAgent: meta.userAgent ?? null, requestId: meta.requestId },
        tx,
      );
      return {
        data: replaced.map((row) => ({
          membership_id: row.membershipId,
          permissions: row.permissions,
        })),
      };
    });
  }
}

function hasFullPageList(role: Role): boolean {
  return role === 'owner' || role === 'admin' || role === 'manager';
}

export async function enrichPages(
  repo: FacebookPageRepository,
  rows: NonNullable<Awaited<ReturnType<FacebookPageRepository['findById']>>>[],
) {
  const [relations, brands] = await Promise.all([
    repo.groupsTagsForPages(rows.map((row) => row.id)),
    repo.findBrandsForPages(rows),
  ]);
  return rows.map((row) => ({
    ...toPageDto(row),
    groups: relations.groups.get(row.id) ?? [],
    tags: relations.tags.get(row.id) ?? [],
    brand: row.brandId ? (brands.get(row.brandId) ?? null) : null,
  }));
}

function toPageDto(row: Awaited<ReturnType<FacebookPageRepository['findById']>> & object) {
  const page = row as NonNullable<Awaited<ReturnType<FacebookPageRepository['findById']>>>;
  return {
    id: page.id,
    brand_id: page.brandId,
    meta_connection_id: page.metaConnectionId,
    provider_page_id: page.providerPageId,
    name: page.name,
    category: page.category,
    picture_url: page.pictureUrl,
    tasks: page.tasks,
    capabilities: page.capabilities,
    capability_checked_at: page.capabilityCheckedAt,
    status: page.status,
    imported_at: page.importedAt,
    archived_at: page.archivedAt,
    created_at: page.createdAt,
    updated_at: page.updatedAt,
  };
}

function diffGrants(
  before: Awaited<ReturnType<PageGrantRepository['listForPage']>>,
  after: Awaited<ReturnType<PageGrantRepository['listForPage']>>,
) {
  const from = new Map(before.map((row) => [row.membershipId, [...row.permissions].sort()]));
  const to = new Map(after.map((row) => [row.membershipId, [...row.permissions].sort()]));
  const ids = [...new Set([...from.keys(), ...to.keys()])].sort();
  return ids
    .map((membershipId) => ({
      membershipId,
      from: from.get(membershipId) ?? [],
      to: to.get(membershipId) ?? [],
    }))
    .filter((change) => JSON.stringify(change.from) !== JSON.stringify(change.to));
}

function notFound(message: string): AppError {
  return new AppError(ErrorCodes.NOT_FOUND, message, 404);
}
