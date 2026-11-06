import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { AuditLogRepository, AuditLogSystemRepository, UserRepository } from '@phobo/database';
import {
  REDACTED,
  addAuditRequestId,
  sanitizeAuditPayload,
  systemContext,
  tenantContext,
} from '@phobo/shared';
import { AuditService, csvCell } from './audit.service.js';

describe('audit CSV export', () => {
  const ctx = tenantContext('019a0000-0000-7000-8000-000000000001', '019a0000-0000-7000-8000-000000000002');
  const makeRow = (id: string, name = '=HYPERLINK("https://bad.example")') => ({
    id,
    createdAt: new Date('2026-11-05T10:00:00.000Z'),
    action: 'brand.create',
    actorType: 'user',
    actorUserId: ctx.userId,
    actor: { email: 'actor@test.local', displayName: name },
    targetType: 'brand',
    targetId: 'b-1',
    payload: { slug: '=1+2', password: undefined },
    ip: null,
  });

  it('escapes spreadsheet formulas, quotes, newlines and tabs', () => {
    expect(csvCell('=1+2')).toBe('"\'=1+2"');
    expect(csvCell(' \t@SUM(1)')).toBe('"\' \t@SUM(1)"');
    expect(csvCell('-12')).toBe('"\'-12"');
    expect(csvCell('hello"\nworld')).toBe('"hello""\nworld"');
  });

  it('viewer cannot export', async () => {
    await expect(new AuditService().exportCsv(ctx, 'viewer', {})).rejects.toMatchObject({ status: 403 });
  });

  it('uses list filtering/redaction and records rows/from/to after successful export', async () => {
    const audit = new AuditService();
    const list = vi
      .spyOn(audit, 'list')
      .mockResolvedValue({ data: [makeRow('id1')] as never, next_cursor: null });
    const record = vi.spyOn(audit, 'record').mockResolvedValue({});
    const from = new Date('2026-11-01T00:00:00.000Z');
    const to = new Date('2026-11-06T00:00:00.000Z');
    const csv = await audit.exportCsv(ctx, 'owner', { action: 'brand.create', from, to });
    expect(csv).toContain("'=");
    expect(csv).not.toContain('password');
    expect(list).toHaveBeenCalledWith(ctx, 'owner', {
      action: 'brand.create',
      from,
      to,
      cursor: undefined,
      limit: 200,
    });
    expect(record).toHaveBeenCalledWith(
      ctx,
      'audit.export',
      { payload: { rows: 1, from: from.toISOString(), to: to.toISOString() } },
      undefined,
    );
  });

  it('rejects more than 50,000 rows with 413 without logging a successful export', async () => {
    const audit = new AuditService();
    const fullPage = Array.from({ length: 200 }, (_, i) => makeRow('row-' + i));
    let pageNumber = 0;
    const list = vi.spyOn(audit, 'list').mockImplementation(async () => {
      pageNumber++;
      return {
        data: (pageNumber <= 250 ? fullPage : [makeRow('extra')]) as never,
        next_cursor: pageNumber <= 250 ? 'next-' + pageNumber : null,
      };
    });
    const record = vi.spyOn(audit, 'record').mockResolvedValue({});
    await expect(audit.exportCsv(ctx, 'admin', {})).rejects.toMatchObject({ status: 413 });
    expect(list).toHaveBeenCalledTimes(251);
    expect(record).not.toHaveBeenCalled();
  });
});

describe('audit payload policy', () => {
  it('allow-list bỏ password/access_token và giữ userId', () => {
    expect(
      sanitizeAuditPayload('auth.login', {
        userId: 'u1',
        password: 'x',
        access_token: 'EAA012345678901234567890123456789',
      }),
    ).toEqual({ userId: 'u1' });
  });

  it('email luôn mask và caller không tự chèn _rid', () => {
    const payload = sanitizeAuditPayload('invitation.create', {
      email: 'Alice@Example.com',
      role: 'viewer',
      _rid: 'caller-controlled',
    });
    expect(payload).toEqual({ email: 'a***@example.com', role: 'viewer' });
    expect(addAuditRequestId(payload, 'server-rid')).toEqual({
      email: 'a***@example.com',
      role: 'viewer',
      _rid: 'server-rid',
    });
  });

  it('deep object fail-safe thay subtree trước khi secret sâu lọt qua', () => {
    let deep: Record<string, unknown> = { password: 'deep-secret' };
    for (let i = 0; i < 14; i++) deep = { nested: deep };
    const payload = sanitizeAuditPayload('page.grant.update', { pageId: 'p1', changes: deep });
    expect(JSON.stringify(payload)).not.toContain('deep-secret');
    expect(JSON.stringify(payload)).toContain(REDACTED);
  });

  it('normalize Date/bigint và drop primitive không JSON-safe', () => {
    const scheduledAt = new Date('2026-11-05T10:00:00.000Z');
    const payload = sanitizeAuditPayload('publication.schedule', {
      publicationId: 'pub-1',
      scheduledAt,
      pageId: 123n,
      ignored: Symbol('x'),
    });
    expect(payload).toEqual({
      publicationId: 'pub-1',
      scheduledAt: scheduledAt.toISOString(),
      pageId: '123',
    });
    expect(() => JSON.stringify(payload)).not.toThrow();
  });

  it('secret.reveal chỉ whitelist capability/resource theo frozen schema', () => {
    expect(
      sanitizeAuditPayload('secret.reveal', {
        capability: 'publish',
        resource: 'meta:user-token',
        secretId: 's1',
        reason: 'debug',
      }),
    ).toEqual({ capability: 'publish', resource: 'meta:user-token' });
  });
});

describe('AuditService actor/context rules', () => {
  it('list batch-load actor bằng findByIds đúng một query', async () => {
    const list = vi.spyOn(AuditLogRepository.prototype, 'list').mockResolvedValue({
      data: [
        {
          id: '019a0000-0000-7000-8000-000000000011',
          organizationId: '019a0000-0000-7000-8000-000000000001',
          actorUserId: '019a0000-0000-7000-8000-000000000002',
          actorType: 'user',
          action: 'brand.delete',
          targetType: 'brand',
          targetId: '019a0000-0000-7000-8000-000000000012',
          payload: {},
          ip: null,
          userAgent: null,
          createdAt: new Date(),
        },
        {
          id: '019a0000-0000-7000-8000-000000000013',
          organizationId: '019a0000-0000-7000-8000-000000000001',
          actorUserId: '019a0000-0000-7000-8000-000000000002',
          actorType: 'user',
          action: 'brand.delete',
          targetType: 'brand',
          targetId: '019a0000-0000-7000-8000-000000000014',
          payload: {},
          ip: null,
          userAgent: null,
          createdAt: new Date(),
        },
      ] as never,
      nextCursor: null,
    });
    const findByIds = vi.spyOn(UserRepository.prototype, 'findByIds').mockResolvedValue([
      {
        id: '019a0000-0000-7000-8000-000000000002',
        email: 'actor@test.local',
        displayName: 'Actor',
      } as never,
    ]);
    const findById = vi.spyOn(UserRepository.prototype, 'findById');
    try {
      const result = await new AuditService().list(
        tenantContext('019a0000-0000-7000-8000-000000000001', '019a0000-0000-7000-8000-000000000009'),
        'owner',
        {},
      );
      expect(findByIds).toHaveBeenCalledTimes(1);
      expect(findByIds).toHaveBeenCalledWith(['019a0000-0000-7000-8000-000000000002']);
      expect(findById).not.toHaveBeenCalled();
      expect(result.data[0]?.actor).toEqual({ email: 'actor@test.local', displayName: 'Actor' });
    } finally {
      list.mockRestore();
      findByIds.mockRestore();
      findById.mockRestore();
    }
  });

  it('TenantContext ép actorUserId từ ctx, không cho caller giả actor', async () => {
    const append = vi.spyOn(AuditLogRepository.prototype, 'append').mockResolvedValue({} as never);
    try {
      await new AuditService().record(
        tenantContext('org-a', 'ctx-user', 'ctx-rid'),
        'brand.delete',
        { actorUserId: 'spoofed-user', targetId: 'brand-a' },
        { ip: '127.0.0.1', userAgent: 'ua', requestId: 'request-rid' },
      );
      expect(append).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: 'ctx-user',
          payload: { _rid: 'request-rid' },
        }),
      );
    } finally {
      append.mockRestore();
    }
  });

  it('TenantContext từ chối organizationId override', async () => {
    await expect(
      new AuditService().record(tenantContext('org-a', 'ctx-user'), 'flag.update', {
        organizationId: '019a0000-0000-7000-8000-000000000001',
      }),
    ).rejects.toThrow(/TenantContext.*organizationId/);
  });

  it('SystemContext thiếu hoặc sai organizationId fail rõ ràng', async () => {
    await expect(new AuditService().record(systemContext('test'), 'flag.update')).rejects.toThrow(
      /organizationId/,
    );
    await expect(
      new AuditService().record(systemContext('test'), 'flag.update', { organizationId: 'bad' }),
    ).rejects.toThrow(/UUID/);
  });

  it('SystemContext có actorUserId ghi actorType user', async () => {
    const append = vi.spyOn(AuditLogSystemRepository.prototype, 'append').mockResolvedValue({} as never);
    try {
      const organizationId = '019a0000-0000-7000-8000-000000000001';
      await new AuditService().record(systemContext('test'), 'flag.update', {
        organizationId,
        actorUserId: '019a0000-0000-7000-8000-000000000002',
        payload: { key: 'x', enabled: true },
      });
      expect(append).toHaveBeenCalledWith(organizationId, expect.objectContaining({ actorType: 'user' }));
    } finally {
      append.mockRestore();
    }
  });

  it('AUTH/ORG/PAGES không còn import audit repository trực tiếp', () => {
    const auth = readFileSync(new URL('../auth/auth.service.ts', import.meta.url), 'utf8');
    const org = readFileSync(new URL('../org/org.service.ts', import.meta.url), 'utf8');
    const pages = readFileSync(new URL('../pages/pages.service.ts', import.meta.url), 'utf8');
    expect(auth).not.toMatch(/AuditLog(?:System)?Repository/);
    expect(org).not.toMatch(/AuditLog(?:System)?Repository/);
    expect(pages).not.toMatch(/AuditLog(?:System)?Repository/);
  });

  it('auth.login_failed dùng system audit path và log warning nếu append lỗi', () => {
    const auth = readFileSync(new URL('../auth/auth.service.ts', import.meta.url), 'utf8');
    expect(auth).toContain("this.audit.record(\n                sys,\n                'auth.login_failed'");
    expect(auth).toContain('auth.login_failed audit append failed');
  });
});
