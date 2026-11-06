import { Injectable, Logger } from '@nestjs/common';
import {
  AuditLogRepository,
  AuditLogSystemRepository,
  UserRepository,
  type AuditListQuery,
  type SystemDb,
  type TenantDb,
} from '@phobo/database';
import { can, type Role } from '@phobo/permissions';
import {
  AUDIT_ACTIONS,
  addAuditRequestId,
  sanitizeAuditPayload,
  systemContext,
  type AuditAction,
  type SystemContext,
  type TenantContext,
} from '@phobo/shared';
import { AppError, ErrorCodes } from '@phobo/shared';
import type { FastifyRequest } from 'fastify';

interface AuditRecordBase {
  targetId?: string | null;
  payload?: Record<string, unknown>;
  actorUserId?: string | null;
}

export interface TenantAuditRecordInput extends AuditRecordBase {
  organizationId?: never;
}

export interface SystemAuditRecordInput extends AuditRecordBase {
  organizationId: string;
}

export interface AuditRequestMeta {
  ip: string | null;
  userAgent: string | null;
  requestId?: string;
}

type AuditDb = TenantDb | SystemDb;
type AuditRequest = FastifyRequest | AuditRequestMeta;
const MAX_AUDIT_EXPORT_ROWS = 50_000;

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  private readonly warnedDroppedKeys = new Set<string>();

  async record(
    ctx: TenantContext,
    action: AuditAction,
    input?: TenantAuditRecordInput,
    req?: AuditRequest,
    db?: AuditDb,
  ): Promise<unknown>;
  async record(
    ctx: SystemContext,
    action: AuditAction,
    input: SystemAuditRecordInput,
    req?: AuditRequest,
    db?: AuditDb,
  ): Promise<unknown>;
  async record(
    ctx: TenantContext | SystemContext,
    action: AuditAction,
    input: TenantAuditRecordInput | SystemAuditRecordInput = {},
    req?: AuditRequest,
    db?: AuditDb,
  ) {
    const request = requestFields(req, ctx.requestId);
    const payload = addAuditRequestId(
      sanitizeAuditPayload(action, input.payload, (key) => this.warnDropped(action, key)),
      request.requestId,
    );
    if (ctx.kind === 'tenant' && input.organizationId !== undefined) {
      throw new Error('AuditService.record với TenantContext không nhận organizationId');
    }
    if (ctx.kind === 'system' && (!input.organizationId || !UUID_RE.test(input.organizationId))) {
      throw new Error('AuditService.record với SystemContext cần organizationId UUID hợp lệ');
    }

    const base = {
      actorUserId: ctx.kind === 'tenant' ? ctx.userId : (input.actorUserId ?? null),
      actorType:
        (ctx.kind === 'tenant' && ctx.userId) || (ctx.kind === 'system' && input.actorUserId)
          ? ('user' as const)
          : ('system' as const),
      action,
      targetType: AUDIT_ACTIONS[action].targetType,
      targetId: input.targetId ?? null,
      payload,
      ip: request.ip,
      userAgent: request.userAgent,
    };

    if (ctx.kind === 'tenant') {
      return new AuditLogRepository(ctx, db as TenantDb | undefined).append(base);
    }
    return new AuditLogSystemRepository(ctx, db as SystemDb | undefined).append(input.organizationId!, base);
  }

  async list(ctx: TenantContext, role: Role, query: AuditListQuery) {
    if (!can({ role }, 'audit.view')) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền xem audit log', 403, { action: 'audit.view' });
    }
    const page = await new AuditLogRepository(ctx).list(query);
    const users = new UserRepository(systemContext('audit-list-users', ctx.requestId));
    const actorIds = [
      ...new Set(page.data.map((row) => row.actorUserId).filter((id): id is string => Boolean(id))),
    ];
    const actorRows = await users.findByIds(actorIds);
    const actors = new Map(
      actorRows.map((user) => [user.id, { email: user.email, displayName: user.displayName }] as const),
    );
    return {
      data: page.data.map((row) => ({
        id: row.id,
        action: row.action,
        actorType: row.actorType,
        actorUserId: row.actorUserId,
        actor: row.actorUserId ? (actors.get(row.actorUserId) ?? null) : null,
        targetType: row.targetType,
        targetId: row.targetId,
        payload: row.payload,
        ip: row.ip,
        createdAt: row.createdAt,
      })),
      next_cursor: page.nextCursor,
    };
  }

  async exportCsv(
    ctx: TenantContext,
    role: Role,
    query: Omit<AuditListQuery, 'cursor' | 'limit'>,
    req?: AuditRequest,
  ): Promise<string> {
    if (!can({ role }, 'audit.view')) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền xuất audit log', 403);
    }

    const lines = [
      'id,created_at,action,actor_type,actor_user_id,actor_email,actor_name,target_type,target_id,payload,ip',
    ];
    let cursor: string | undefined;
    let rows = 0;
    do {
      const page = await this.list(ctx, role, { ...query, cursor, limit: 200 });
      for (const row of page.data) {
        rows++;
        if (rows > MAX_AUDIT_EXPORT_ROWS) {
          throw new AppError(ErrorCodes.VALIDATION, 'Xuất audit vượt giới hạn 50.000 dòng', 413, {
            maxRows: MAX_AUDIT_EXPORT_ROWS,
          });
        }
        lines.push(
          [
            row.id,
            row.createdAt.toISOString(),
            row.action,
            row.actorType,
            row.actorUserId,
            row.actor?.email,
            row.actor?.displayName,
            row.targetType,
            row.targetId,
            JSON.stringify(row.payload),
            row.ip,
          ]
            .map(csvCell)
            .join(','),
        );
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor);

    await this.record(
      ctx,
      'audit.export',
      {
        payload: { rows, from: query.from?.toISOString(), to: query.to?.toISOString() },
      },
      req,
    );
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  private warnDropped(action: AuditAction, key: string): void {
    if (process.env.NODE_ENV === 'production') return;
    const token = `${action}:${key}`;
    if (this.warnedDroppedKeys.has(token)) return;
    this.warnedDroppedKeys.add(token);
    this.logger.warn(`Audit payload dropped non-whitelisted key: ${token}`);
  }
}

/** Quote CSV and neutralize formulas before spreadsheet import. */
export function csvCell(value: unknown): string {
  const text = value == null ? '' : String(value);
  const first = text.trimStart().charAt(0);
  const safe = first && '=+-@'.includes(first) ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestFields(req: AuditRequest | undefined, fallbackRequestId?: string) {
  if (!req) return { ip: null, userAgent: null, requestId: fallbackRequestId };
  if ('headers' in req) {
    return {
      ip: req.ip ?? null,
      userAgent: (req.headers['user-agent'] ?? null)?.slice(0, 256) ?? null,
      requestId: String(req.id ?? fallbackRequestId ?? ''),
    };
  }
  return {
    ip: req.ip ?? null,
    userAgent: req.userAgent?.slice(0, 256) ?? null,
    requestId: req.requestId ?? fallbackRequestId,
  };
}
