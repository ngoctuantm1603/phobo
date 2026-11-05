import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '@phobo/shared';
import {
  AuditLogRepository,
  AuditLogSystemRepository,
  BrandRepository,
  DomainEventRepository,
  DomainEventSystemRepository,
  FeatureFlagRepository,
  FeatureFlagSystemRepository,
  InvitationRepository,
  InvitationSystemRepository,
  JobOutboxRepository,
  JobOutboxSystemRepository,
  MembershipRepository,
  OrganizationRepository,
  SessionRepository,
  SessionSystemRepository,
  StaleDeliveryClaimError,
  TenantViolationError,
  UserRepository,
  createSystemClient,
  disconnectPrisma,
  withTenantTx,
} from '../index.js';
import {
  createTestOrgs,
  createTestUser,
  deleteTestUsers,
  expectTenantIsolation,
  tenantCtx,
  tenantDb,
  type TestOrgs,
} from '../testing/index.js';

// DB-01 acceptance: mọi repository chính qua harness 4 bước; nested write bị chặn; append-only; UoW rollback; outbox/deliveries.
const sysCtx = systemContext('db-01-test');
let orgs: TestOrgs;
let A = '';
let B = '';
const users: string[] = [];

beforeAll(async () => {
  orgs = await createTestOrgs(2, 'db01');
  [A, B] = orgs.ids as [string, string];
});

afterAll(async () => {
  await orgs.cleanup();
  await deleteTestUsers(users);
  await disconnectPrisma();
});

async function newUser(label: string) {
  const u = await createTestUser(label);
  users.push(u.id);
  return u;
}

describe('harness: isolation cho từng repository', () => {
  it('Brand', async () => {
    await expectTenantIsolation(A, B, {
      model: 'Brand',
      seed: (org) =>
        new BrandRepository(tenantCtx(org)).create({ name: `Brand ${org}`, slug: `brand-${org}` }),
      readAll: (org) => new BrandRepository(tenantCtx(org)).list(),
      mutate: (org, row) => new BrandRepository(tenantCtx(org)).delete(row.id),
      createFor: async (org, target) =>
        tenantDb(org).brand.create({
          data: { organizationId: target, name: 'cross', slug: `cross-${Date.now()}` } as never,
        }),
    });
  });

  it('Membership', async () => {
    await expectTenantIsolation(A, B, {
      model: 'Membership',
      seed: async (org) => {
        const u = await newUser('m');
        return new MembershipRepository(tenantCtx(org)).create({ userId: u.id, role: 'viewer' });
      },
      readAll: async (org) => (await new MembershipRepository(tenantCtx(org)).list()).data,
      mutate: async (org, row) =>
        tenantDb(org)
          .membership.updateMany({ where: { id: row.id }, data: { role: 'admin' } })
          .then((r) => r.count),
      createFor: async (org, target) =>
        tenantDb(org).membership.create({
          data: { userId: users[0]!, role: 'viewer', organizationId: target } as never,
        }),
    });
  });

  it('Session (tenant) + Invitation', async () => {
    const u = await newUser('s');
    const sessSys = new SessionSystemRepository(sysCtx);
    await expectTenantIsolation(A, B, {
      model: 'Session',
      seed: (org) =>
        sessSys.create({
          userId: u.id,
          organizationId: org,
          tokenHash: `h-${org}-${Date.now()}`,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      readAll: (org) => new SessionRepository(tenantCtx(org)).listActiveForUser(u.id),
      mutate: (org, row) => new SessionRepository(tenantCtx(org)).revoke(row.id),
    });
    await expectTenantIsolation(A, B, {
      model: 'Invitation',
      seed: (org) =>
        new InvitationRepository(tenantCtx(org)).create({
          email: `inv-${org}@test.local`,
          role: 'editor',
          tokenHash: `t-${org}-${Date.now()}`,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      readAll: (org) => new InvitationRepository(tenantCtx(org)).listPending(),
      mutate: (org, row) => new InvitationRepository(tenantCtx(org)).revoke(row.id),
    });
  });

  it('AuditLog, JobOutbox, DomainEvent, FeatureFlag', async () => {
    await expectTenantIsolation(A, B, {
      model: 'AuditLog',
      seed: (org) =>
        new AuditLogRepository(tenantCtx(org)).append({
          actorType: 'system',
          action: 'iso',
          targetType: 't',
        }),
      readAll: async (org) => (await new AuditLogRepository(tenantCtx(org)).list({ action: 'iso' })).data,
      // append-only: mutate hợp lệ duy nhất là "không có" → đếm bằng deleteMany qua tenant client (phải 0 vì scope).
      mutate: (org, row) =>
        tenantDb(org)
          .auditLog.deleteMany({ where: { id: row.id, action: 'never-matches' } })
          .then((r) => r.count),
    });
    await expectTenantIsolation(A, B, {
      model: 'JobOutbox',
      seed: (org) =>
        new JobOutboxRepository(tenantCtx(org)).enqueue({ kind: 'maintenance', aggregateId: `agg-${org}` }),
      readAll: (org) => new JobOutboxRepository(tenantCtx(org)).listPending(),
      mutate: (org, row) =>
        tenantDb(org)
          .jobOutbox.deleteMany({ where: { id: row.id } })
          .then((r) => r.count),
    });
    await expectTenantIsolation(A, B, {
      model: 'DomainEvent',
      seed: (org) =>
        new DomainEventRepository(tenantCtx(org)).append(
          { type: 'iso.test', aggregateType: 'iso', aggregateId: org },
          ['notify'],
        ),
      readAll: (org) => new DomainEventRepository(tenantCtx(org)).listByAggregate('iso', org),
      mutate: (org, row) =>
        tenantDb(org)
          .domainEventDelivery.updateMany({ where: { eventId: row.id }, data: { status: 'failed' } })
          .then((r) => r.count),
    });
    await expectTenantIsolation(A, B, {
      model: 'FeatureFlag',
      seed: (org) => new FeatureFlagRepository(tenantCtx(org)).set('iso.flag', true),
      readAll: (org) => tenantDb(org).featureFlag.findMany({ where: { key: 'iso.flag' } }),
      mutate: (org, row) =>
        tenantDb(org)
          .featureFlag.updateMany({ where: { id: row.id }, data: { enabled: false } })
          .then((r) => r.count),
    });
  });
});

describe('nested relation write bị chặn ở extension', () => {
  it('membership.create với user.connect → TenantViolationError', async () => {
    const u = await newUser('n');
    await expect(
      tenantDb(A).membership.create({ data: { role: 'viewer', user: { connect: { id: u.id } } } as never }),
    ).rejects.toBeInstanceOf(TenantViolationError);
    await expect(
      tenantDb(A).membership.update({
        where: { id: 'x' },
        data: { organization: { connect: { id: B } } } as never,
      }),
    ).rejects.toBeInstanceOf(TenantViolationError);
  });
});

describe('append-only trigger', () => {
  it('bypass chỉ có hiệu lực trong transaction tooling (SET LOCAL)', async () => {
    const a = await new AuditLogSystemRepository(sysCtx).append(A, {
      actorType: 'worker',
      action: 'bypass',
      targetType: 't',
    });
    const { withAppendOnlyBypass } = await import('../tooling/append-only-bypass.js');
    await withAppendOnlyBypass(systemContext('test-bypass'), async (tx) => {
      await tx.auditLog.delete({ where: { id: a.id } });
    });
    // Ngoài transaction đó: vẫn chặn
    const b = await new AuditLogSystemRepository(sysCtx).append(A, {
      actorType: 'worker',
      action: 'bypass2',
      targetType: 't',
    });
    await expect(createSystemClient(sysCtx).auditLog.delete({ where: { id: b.id } })).rejects.toThrow(
      /append-only/,
    );
  });

  it('UPDATE audit_logs / DELETE domain_events bằng system client → lỗi', async () => {
    const sys = createSystemClient(sysCtx);
    const a = await new AuditLogSystemRepository(sysCtx).append(A, {
      actorType: 'worker',
      action: 'trg',
      targetType: 't',
    });
    await expect(sys.auditLog.update({ where: { id: a.id }, data: { action: 'x' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(sys.auditLog.delete({ where: { id: a.id } })).rejects.toThrow(/append-only/);
    const ev = await new DomainEventRepository(tenantCtx(A)).append(
      { type: 'trg', aggregateType: 't', aggregateId: 'x' },
      [],
    );
    await expect(sys.domainEvent.delete({ where: { id: ev.id } })).rejects.toThrow(/append-only/);
    await expect(sys.domainEvent.update({ where: { id: ev.id }, data: { type: 'y' } })).rejects.toThrow(
      /append-only/,
    );
  });
});

describe('withTenantTx', () => {
  it('rollback khi ném lỗi sau append', async () => {
    const action = `tx-${Date.now()}`;
    await expect(
      withTenantTx(tenantCtx(A), async (tx) => {
        await new AuditLogRepository(tenantCtx(A), tx).append({
          actorType: 'system',
          action,
          targetType: 't',
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const after = await new AuditLogRepository(tenantCtx(A)).list({ action });
    expect(after.data).toHaveLength(0);
  });

  it('commit khi thành công, tx vẫn scope tenant', async () => {
    const action = `tx-ok-${Date.now()}`;
    await withTenantTx(tenantCtx(A), async (tx) => {
      await new AuditLogRepository(tenantCtx(A), tx).append({ actorType: 'system', action, targetType: 't' });
      await expect(tx.auditLog.findMany({ where: { organizationId: B } })).rejects.toBeInstanceOf(
        TenantViolationError,
      );
    });
    expect((await new AuditLogRepository(tenantCtx(A)).list({ action })).data).toHaveLength(1);
  });
});

describe('outbox + deliveries', () => {
  it('enqueue idempotent; claimBatch không trả dòng đã claim; ack xóa', async () => {
    const repo = new JobOutboxRepository(tenantCtx(A));
    const agg = `pub-${Date.now()}`;
    const first = await repo.enqueue({ kind: 'publish', aggregateId: agg, generation: 1 });
    const again = await repo.enqueue({ kind: 'publish', aggregateId: agg, generation: 1 });
    expect(again.id).toBe(first.id);
    const sysRepo = new JobOutboxSystemRepository(sysCtx);
    const claimed = await sysRepo.claimBatch(500);
    expect(claimed.some((j) => j.id === first.id)).toBe(true);
    const claimedAgain = await sysRepo.claimBatch(500);
    expect(claimedAgain.some((j) => j.id === first.id)).toBe(false);
    expect(await sysRepo.ack([first.id])).toBe(1);
  });

  it('append event tạo đúng 1 delivery/consumer cùng org; claim theo consumer với lease', async () => {
    const repo = new DomainEventRepository(tenantCtx(A));
    const ev = await repo.append({ type: 'x', aggregateType: 'y', aggregateId: 'z' }, [
      'notify',
      'audit',
      'notify',
    ]);
    const dels = await repo.listDeliveries(ev.id);
    expect(dels.map((d) => d.consumer).sort()).toEqual(['audit', 'notify']);
    expect(dels.every((d) => d.organizationId === A)).toBe(true);
    const sysRepo = new DomainEventSystemRepository(sysCtx);
    const claimed = await sysRepo.claimDeliveries('notify', 500);
    const mine = claimed.find((d) => d.eventId === ev.id);
    expect(mine?.attempts).toBe(1);
    expect(mine?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    const twice = await sysRepo.claimDeliveries('notify', 500);
    expect(twice.some((d) => d.eventId === ev.id)).toBe(false);
    await sysRepo.markDelivery(ev.id, 'notify', mine!.attempts, 'done');
    const after = await repo.listDeliveries(ev.id);
    expect(after.find((d) => d.consumer === 'notify')).toMatchObject({ status: 'done' });
    expect(after.find((d) => d.consumer === 'notify')?.processedAt).not.toBeNull();
  });

  it('fencing: worker A mất lease, B claim attempt 2 → A mark bị từ chối, B mark thành công', async () => {
    const repo = new DomainEventRepository(tenantCtx(A));
    const sysRepo = new DomainEventSystemRepository(sysCtx);
    const ev = await repo.append({ type: 'fence', aggregateType: 'y', aggregateId: 'z' }, ['audit']);
    const [a] = (await sysRepo.claimDeliveries('audit', 500, 1000)).filter((d) => d.eventId === ev.id);
    expect(a?.attempts).toBe(1);
    await new Promise((r) => setTimeout(r, 1100)); // lease 1 s hết hạn
    const [b] = (await sysRepo.claimDeliveries('audit', 500, 60_000)).filter((d) => d.eventId === ev.id);
    expect(b?.attempts).toBe(2);
    await expect(sysRepo.markDelivery(ev.id, 'audit', a!.attempts, 'done')).rejects.toBeInstanceOf(
      StaleDeliveryClaimError,
    );
    await expect(sysRepo.markDelivery(ev.id, 'audit', a!.attempts, 'failed', { error: 'x' })).rejects.toThrow(
      /Stale/,
    );
    // retry: giữ pending, đặt retryAt và TĂNG attempts → token của B thành stale ngay (Codex MUST-2)
    await sysRepo.markDelivery(ev.id, 'audit', b!.attempts, 'retry', {
      error: 'tạm lỗi',
      retryAt: new Date(Date.now() - 1000),
    });
    const afterRetry = (await repo.listDeliveries(ev.id)).find((d) => d.consumer === 'audit');
    expect(afterRetry).toMatchObject({ status: 'pending', attempts: 3, lastError: 'tạm lỗi' });
    await expect(sysRepo.markDelivery(ev.id, 'audit', b!.attempts, 'done')).rejects.toBeInstanceOf(
      StaleDeliveryClaimError,
    );
    // claim lại sau retryAt → token mới (attempts 4) → done OK
    const [c] = (await sysRepo.claimDeliveries('audit', 500, 60_000)).filter((d) => d.eventId === ev.id);
    expect(c?.attempts).toBe(4);
    await sysRepo.markDelivery(ev.id, 'audit', c!.attempts, 'done');
    expect((await repo.listDeliveries(ev.id)).find((d) => d.consumer === 'audit')?.status).toBe('done');
    // đã done → mọi mark tiếp theo đều stale
    await expect(sysRepo.markDelivery(ev.id, 'audit', c!.attempts, 'done')).rejects.toBeInstanceOf(
      StaleDeliveryClaimError,
    );
  });
});

describe('feature flags', () => {
  it('global partial unique + fallback org → global → default', async () => {
    const key = `ff-${Date.now()}`;
    const sysRepo = new FeatureFlagSystemRepository(sysCtx);
    await sysRepo.setGlobal(key, true);
    await sysRepo.setGlobal(key, true);
    expect((await sysRepo.listGlobal()).filter((f) => f.key === key)).toHaveLength(1);
    // Race/duplicate thẳng vào DB cũng bị chặn bởi partial unique
    await expect(
      createSystemClient(sysCtx).featureFlag.create({ data: { key, enabled: false, organizationId: null } }),
    ).rejects.toThrow();
    const tenantRepo = new FeatureFlagRepository(tenantCtx(A));
    expect((await tenantRepo.get(key)).scope).toBe('global');
    await tenantRepo.set(key, false);
    expect(await tenantRepo.get(key)).toMatchObject({ enabled: false, scope: 'organization' });
    expect((await new FeatureFlagRepository(tenantCtx(B)).get(key)).scope).toBe('global');
    expect((await tenantRepo.get('missing')).scope).toBe('default');
  });
});

describe('system repositories', () => {
  it('Organization/User/Membership summary', async () => {
    const orgRepo = new OrganizationRepository(sysCtx);
    const org = await orgRepo.findById(A);
    expect(org?.id).toBe(A);
    const u = await newUser('sys');
    const userRepo = new UserRepository(sysCtx);
    expect((await userRepo.findByEmail(u.email))?.id).toBe(u.id);
    await new MembershipRepository(tenantCtx(A)).create({
      userId: u.id,
      role: 'manager',
      acceptedAt: new Date(),
    });
    await new MembershipRepository(tenantCtx(B)).create({ userId: u.id, role: 'viewer' });
    const ms = await userRepo.listMembershipsForUser(u.id);
    expect(ms.map((m) => [m.organizationId, m.role])).toEqual([
      [A, 'manager'],
      [B, 'viewer'],
    ]);
    const inv = new InvitationSystemRepository(sysCtx);
    expect(await inv.findActiveByTokenHash('nope')).toBeNull();
  });
});
