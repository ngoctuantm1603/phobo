// Harness test cô lập tenant (DB-01). Không phụ thuộc vitest: vi phạm → ném Error để test framework nào cũng dùng được.
import { systemContext, tenantContext, type TenantContext } from '@phobo/shared';
import { createSystemClient, createTenantClient, TenantViolationError } from '../tenant-client.js';
import type { TenantClient } from '../tenant-client.js';
import { withAppendOnlyBypass } from '../tooling/append-only-bypass.js';

export interface TestOrgs {
  ids: string[];
  /** Xóa org (cascade) + user tạo bởi harness. Gọi trong afterAll. */
  cleanup(): Promise<void>;
}

const sys = () => createSystemClient(systemContext('test-harness'));

export async function createTestOrgs(n = 2, prefix = 'iso'): Promise<TestOrgs> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const org = await sys().organization.create({
      data: { name: `${prefix}-${i}`, slug: `${prefix}-${i}-${stamp}` },
    });
    ids.push(org.id);
  }
  return {
    ids,
    async cleanup() {
      await deleteTestOrgs(ids);
    },
  };
}

/** Xóa org test (cascade qua audit_logs/domain_events append-only → cần bypass có lý do). */
export async function deleteTestOrgs(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await withAppendOnlyBypass(systemContext('test-harness-cleanup'), async (tx) => {
    await tx.organization.deleteMany({ where: { id: { in: ids } } });
  });
}

export async function createTestUser(label = 'u'): Promise<{ id: string; email: string }> {
  const u = await sys().user.create({
    data: {
      email: `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`,
      passwordHash: 'test',
      displayName: label,
    },
  });
  return { id: u.id, email: u.email };
}

export async function deleteTestUsers(ids: string[]): Promise<void> {
  await sys().user.deleteMany({ where: { id: { in: ids } } });
}

export function tenantCtx(organizationId: string, userId: string | null = null): TenantContext {
  return tenantContext(organizationId, userId, 'test');
}

export function tenantDb(organizationId: string): TenantClient {
  return createTenantClient(tenantCtx(organizationId));
}

export interface IsolationSpec<TRow extends { organizationId: string }> {
  model: string;
  /** Tạo 1 row thuộc org (bằng system client / repository). Trả về row. */
  seed(organizationId: string): Promise<TRow>;
  /** Đọc bằng repository/tenant client của org `asOrg`: trả mọi row model này mà org đó thấy. */
  readAll(asOrg: string): Promise<TRow[]>;
  /** Sửa/xóa row `row` khi đang ở org `asOrg`; trả số dòng bị ảnh hưởng. */
  mutate(asOrg: string, row: TRow): Promise<number>;
  /** Cố tạo row cho org `targetOrg` khi đang ở `asOrg` (phải bị từ chối). Bỏ qua nếu undefined. */
  createFor?(asOrg: string, targetOrg: string): Promise<unknown>;
}

function fail(model: string, step: string, detail: string): never {
  throw new Error(`[tenant-isolation:${model}] ${step}: ${detail}`);
}

/**
 * Kiểm tra 4 bước: A thấy của A; A không thấy của B; A không sửa/xóa được của B; A không tạo được cho B.
 * Mỗi repository chính trong DB-01 phải chạy qua harness này (acceptance).
 */
export async function expectTenantIsolation<TRow extends { organizationId: string }>(
  orgA: string,
  orgB: string,
  spec: IsolationSpec<TRow>,
): Promise<void> {
  const rowA = await spec.seed(orgA);
  const rowB = await spec.seed(orgB);
  if (rowA.organizationId !== orgA || rowB.organizationId !== orgB) fail(spec.model, 'seed', 'row sai org');

  const seenByA = await spec.readAll(orgA);
  if (!seenByA.some((r) => r.organizationId === orgA)) fail(spec.model, 'read-own', 'A không thấy row của A');
  if (seenByA.some((r) => r.organizationId !== orgA))
    fail(spec.model, 'read-cross', 'A thấy row của org khác');

  const affected = await spec.mutate(orgA, rowB);
  if (affected !== 0) fail(spec.model, 'mutate-cross', `A sửa/xóa được ${affected} row của B`);
  const stillB = await spec.readAll(orgB);
  if (!stillB.some((r) => r.organizationId === orgB)) fail(spec.model, 'mutate-cross', 'row của B biến mất');

  if (spec.createFor) {
    let rejected = false;
    try {
      await spec.createFor(orgA, orgB);
    } catch (e) {
      rejected = e instanceof TenantViolationError || e instanceof Error;
    }
    if (!rejected) fail(spec.model, 'create-cross', 'A tạo được row cho B');
    const afterB = await spec.readAll(orgB);
    const leaked = afterB.filter((r) => r.organizationId !== orgB);
    if (leaked.length) fail(spec.model, 'create-cross', 'row lạ xuất hiện ở B');
  }
}
