import type { ActorType, AuditLog, Prisma } from '../generated/prisma/client.js';
import type { SystemContext, TenantContext } from '@phobo/shared';
import {
  SystemRepository,
  TenantRepository,
  assertTenantRows,
  clampLimit,
  toPage,
  type CursorQuery,
  type Page,
  type SystemDb,
  type TenantDb,
} from './base.js';

export interface AppendAuditInput {
  actorUserId?: string | null;
  actorType: ActorType;
  action: string;
  targetType: string;
  targetId?: string | null;
  /** Đã qua whitelist + redact ở AuditService (AUDIT-01). Repository không kiểm tra nội dung. */
  payload?: Prisma.InputJsonValue;
  ip?: string | null;
  userAgent?: string | null;
}

export interface AuditListQuery extends CursorQuery {
  targetType?: string;
  targetId?: string;
  actorUserId?: string;
  action?: string;
  from?: Date;
  to?: Date;
}

function buildWhere(q: AuditListQuery): Prisma.AuditLogWhereInput {
  return {
    ...(q.cursor ? { id: { lt: q.cursor } } : {}),
    ...(q.targetType ? { targetType: q.targetType } : {}),
    ...(q.targetId ? { targetId: q.targetId } : {}),
    ...(q.actorUserId ? { actorUserId: q.actorUserId } : {}),
    ...(q.action ? { action: q.action } : {}),
    ...(q.from || q.to
      ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } }
      : {}),
  };
}

/** Append-only: chỉ append + list. DB có trigger chặn UPDATE/DELETE (migration append_only_guard). */
export class AuditLogRepository extends TenantRepository {
  constructor(ctx: TenantContext, db?: TenantDb) {
    super(ctx, db);
  }

  append(input: AppendAuditInput): Promise<AuditLog> {
    return this.db.auditLog.create({
      data: {
        organizationId: this.organizationId,
        actorUserId: input.actorUserId ?? null,
        actorType: input.actorType,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        payload: input.payload ?? {},
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
      },
    });
  }

  /** Mới nhất trước (id uuid v7 giảm dần). */
  async list(q: AuditListQuery = {}): Promise<Page<AuditLog>> {
    const limit = clampLimit(q.limit);
    const rows = await this.db.auditLog.findMany({
      where: buildWhere(q),
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'AuditLog'), limit);
  }
}

/** Worker/system ghi audit cho một org cụ thể (actorType system|worker). */
export class AuditLogSystemRepository extends SystemRepository {
  constructor(ctx: SystemContext, db?: SystemDb) {
    super(ctx, db);
  }

  append(organizationId: string, input: AppendAuditInput): Promise<AuditLog> {
    return this.db.auditLog.create({
      data: {
        organizationId,
        actorUserId: input.actorUserId ?? null,
        actorType: input.actorType,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        payload: input.payload ?? {},
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
      },
    });
  }
}
