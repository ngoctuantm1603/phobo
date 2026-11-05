import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext, tenantContext } from '@phobo/shared';
import {
  createSystemClient,
  createTenantClient,
  disconnectPrisma,
  getBasePrisma,
  TenantViolationError,
} from '../index.js';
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
