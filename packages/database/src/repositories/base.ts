import type { SystemContext, TenantContext } from '@phobo/shared';
import {
  createSystemClient,
  createTenantClient,
  TenantViolationError,
  type SystemClient,
  type TenantClient,
} from '../tenant-client.js';

/** Client (hoặc transaction client) đã bọc tenant-scope. Transaction tương tác của Prisma giữ nguyên extension. */
export type TenantTx = Omit<TenantClient, '$transaction' | '$connect' | '$disconnect' | '$extends' | '$on'>;
export type SystemTx = Omit<SystemClient, '$transaction' | '$connect' | '$disconnect' | '$extends' | '$on'>;
export type TenantDb = TenantClient | TenantTx;
export type SystemDb = SystemClient | SystemTx;

/** Phân trang cursor theo id (uuid v7 tăng dần theo thời gian). */
export interface CursorQuery {
  cursor?: string;
  limit?: number;
}
export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;

export function clampLimit(limit?: number): number {
  if (!limit || limit < 1) return DEFAULT_PAGE;
  return Math.min(limit, MAX_PAGE);
}

export function toPage<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  return { data, nextCursor: hasMore ? (data[data.length - 1]?.id ?? null) : null };
}

/** Defense in depth: mọi row Tenant repository trả về phải thuộc đúng org của ctx. */
export function assertTenantRow<T extends { organizationId: string }>(
  row: T,
  ctx: TenantContext,
  model: string,
): T {
  if (row.organizationId !== ctx.organizationId) {
    throw new TenantViolationError(model, 'read', 'row.organizationId khác TenantContext');
  }
  return row;
}

export function assertTenantRows<T extends { organizationId: string }>(
  rows: T[],
  ctx: TenantContext,
  model: string,
): T[] {
  for (const r of rows) assertTenantRow(r, ctx, model);
  return rows;
}

/** Repository chạy trong một tenant. Nhận `db` để dùng chung transaction (withTenantTx). */
export abstract class TenantRepository {
  protected readonly db: TenantDb;
  constructor(
    protected readonly ctx: TenantContext,
    db?: TenantDb,
  ) {
    if (ctx.kind !== 'tenant' || !ctx.organizationId) {
      throw new TenantViolationError(this.constructor.name, 'ctor', 'cần TenantContext');
    }
    this.db = db ?? createTenantClient(ctx);
  }
  protected get organizationId(): string {
    return this.ctx.organizationId;
  }
}

/** Repository cho job hệ thống / bước chưa có tenant (login, accept invitation, dispatcher). */
export abstract class SystemRepository {
  protected readonly db: SystemDb;
  constructor(
    protected readonly ctx: SystemContext,
    db?: SystemDb,
  ) {
    if (ctx.kind !== 'system' || !ctx.reason) {
      throw new Error(`${this.constructor.name} cần SystemContext có reason`);
    }
    this.db = db ?? createSystemClient(ctx);
  }
}
