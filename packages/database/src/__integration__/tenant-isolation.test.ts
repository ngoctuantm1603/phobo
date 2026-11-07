import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext, tenantContext } from '@phobo/shared';
import {
  createSystemClient,
  createTenantClient,
  disconnectPrisma,
  getBasePrisma,
  TenantViolationError,
  withTenantTx,
} from '../index.js';
import { MODEL_TABLE_NAMES, TENANT_SCOPED_MODEL_NAMES } from '../generated/prisma/tenant-metadata.js';
import { listOrganizationScopedTables } from '../tooling/tenant-metadata-check.js';
import { deleteTestOrgs } from '../testing/index.js';

// Acceptance DB-00: tenant A không đọc/sửa/xóa được row của tenant B, và không tạo được row cho tenant khác.
const sys = createSystemClient(systemContext('integration-test-setup'));
let orgA = '';
let orgB = '';
let userId = '';

beforeAll(async () => {
  const stamp = Date.now();
  const a = await sys.organization.create({ data: { name: 'A', slug: `a-${stamp}` } });
  const b = await sys.organization.create({ data: { name: 'B', slug: `b-${stamp}` } });
  const u = await sys.user.create({
    data: { email: `iso-${stamp}@test.local`, passwordHash: 'x', displayName: 'iso' },
  });
  orgA = a.id;
  orgB = b.id;
  userId = u.id;
  await sys.auditLog.createMany({
    data: [
      { organizationId: orgA, actorType: 'system', action: 'test.a', targetType: 't' },
      { organizationId: orgB, actorType: 'system', action: 'test.b', targetType: 't' },
    ],
  });
});

afterAll(async () => {
  await deleteTestOrgs([orgA, orgB]);
  await sys.user.deleteMany({ where: { id: userId } });
  await disconnectPrisma();
});

describe('tenant isolation', () => {
  it('generated tenant metadata matches every real organization_id column', async () => {
    const columns = await listOrganizationScopedTables();
    const expected = [...TENANT_SCOPED_MODEL_NAMES].map((model) => MODEL_TABLE_NAMES[model]).sort();
    expect(columns.sort()).toEqual(expected);
  });

  it('interactive tenant transaction sees its writes and rolls back every query', async () => {
    const key = `tx7-${Date.now()}`;
    const ctx = tenantContext(orgA, null);
    await expect(
      withTenantTx(ctx, async (tx) => {
        expect('$transaction' in tx).toBe(false);
        const created = await tx.featureFlag.create({ data: { key, enabled: true } });
        expect((await tx.featureFlag.findFirst({ where: { key } }))?.id).toBe(created.id);
        expect(
          (await tx.featureFlag.updateMany({ where: { id: created.id }, data: { enabled: false } })).count,
        ).toBe(1);
        throw new Error('test rollback');
      }),
    ).rejects.toThrow('test rollback');
    expect(await sys.featureFlag.count({ where: { organizationId: orgA, key } })).toBe(0);
  });

  it('findMany chỉ thấy row của org mình', async () => {
    const dbA = createTenantClient(tenantContext(orgA, null), getBasePrisma());
    const rows = await dbA.auditLog.findMany({ where: { action: { startsWith: 'test.' } } });
    expect(rows.map((r) => r.action)).toEqual(['test.a']);
  });

  it('findFirst/count không rò sang org khác', async () => {
    const dbA = createTenantClient(tenantContext(orgA, null), getBasePrisma());
    expect(await dbA.auditLog.findFirst({ where: { action: 'test.b' } })).toBeNull();
    expect(await dbA.auditLog.count({ where: { action: 'test.b' } })).toBe(0);
  });

  it('updateMany/deleteMany không chạm org khác', async () => {
    const dbA = createTenantClient(tenantContext(orgA, null), getBasePrisma());
    const upd = await dbA.featureFlag.updateMany({ where: { key: 'nope' }, data: { enabled: true } });
    expect(upd.count).toBe(0);
    const del = await dbA.auditLog.deleteMany({ where: { action: 'test.b' } });
    expect(del.count).toBe(0);
    expect(await sys.auditLog.count({ where: { organizationId: orgB, action: 'test.b' } })).toBe(1);
  });

  it('create luôn gắn organization_id của ctx; cố ghi org khác → TenantViolationError', async () => {
    const dbA = createTenantClient(tenantContext(orgA, null), getBasePrisma());
    const created = await dbA.featureFlag.create({ data: { key: `f-${Date.now()}`, enabled: true } });
    expect(created.organizationId).toBe(orgA);
    await expect(
      dbA.featureFlag.create({ data: { key: 'evil', organizationId: orgB } as never }),
    ).rejects.toBeInstanceOf(TenantViolationError);
    await expect(dbA.auditLog.findMany({ where: { organizationId: orgB } })).rejects.toBeInstanceOf(
      TenantViolationError,
    );
  });

  it('domain_event_deliveries scope theo tenant và FK composite chặn event khác org', async () => {
    const ev = await sys.domainEvent.create({
      data: { organizationId: orgB, type: 'test.ev', aggregateType: 't', aggregateId: 'x' },
    });
    await sys.domainEventDelivery.create({
      data: { eventId: ev.id, organizationId: orgB, consumer: 'notify' },
    });
    const dbA = createTenantClient(tenantContext(orgA, null), getBasePrisma());
    expect(await dbA.domainEventDelivery.count()).toBe(0);
    // Tenant A tự gắn organizationId=A nhưng event thuộc B → composite FK (event_id, organization_id) từ chối.
    await expect(
      dbA.domainEventDelivery.create({ data: { eventId: ev.id, consumer: 'audit' } }),
    ).rejects.toThrow();
    const dbB = createTenantClient(tenantContext(orgB, null), getBasePrisma());
    expect(await dbB.domainEventDelivery.count()).toBe(1);
  });

  it('membership của org B không hiện trong org A', async () => {
    await sys.membership.create({ data: { organizationId: orgB, userId, role: 'viewer' } });
    const dbA = createTenantClient(tenantContext(orgA, null), getBasePrisma());
    expect(await dbA.membership.count()).toBe(0);
    const dbB = createTenantClient(tenantContext(orgB, null), getBasePrisma());
    expect(await dbB.membership.count()).toBe(1);
  });
});
