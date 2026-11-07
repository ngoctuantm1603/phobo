import type { SystemContext, TenantContext } from '@phobo/shared';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createSystemClient, createTenantClient } from '../tenant-client.js';
import type { SystemTx, TenantTx } from './base.js';

export interface TxOptions {
  /** ms, mặc định Prisma 5000 */
  timeout?: number;
  maxWait?: number;
}

/**
 * Chạy `fn` trong một transaction tương tác đã bọc tenant-scope.
 * Dùng cho bất biến "ghi outbox/event/audit cùng transaction với thay đổi nghiệp vụ" (SCHEMA-v0.2 §8.4).
 * Ném lỗi ở bất kỳ đâu trong `fn` → rollback toàn bộ.
 */
export async function withTenantTx<T>(
  ctx: TenantContext,
  fn: (tx: TenantTx) => Promise<T>,
  opts: TxOptions = {},
  prisma?: PrismaClient,
): Promise<T> {
  const client = createTenantClient(ctx, prisma);
  return client.$transaction(async (tx) => fn(tx as unknown as TenantTx), opts);
}

export async function withSystemTx<T>(
  ctx: SystemContext,
  fn: (tx: SystemTx) => Promise<T>,
  opts: TxOptions = {},
  prisma?: PrismaClient,
): Promise<T> {
  const client = createSystemClient(ctx, prisma);
  return client.$transaction(async (tx) => fn(tx as unknown as SystemTx), opts);
}
