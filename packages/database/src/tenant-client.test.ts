import { describe, expect, it } from 'vitest';
import { RELATION_FIELDS, TENANT_SCOPED_MODELS } from './tenant-client.js';
import { assertTenantRow, clampLimit, toPage } from './repositories/base.js';
import { tenantContext } from '@phobo/shared';
import { TenantViolationError } from './tenant-client.js';

describe('TENANT_SCOPED_MODELS', () => {
  it('chứa mọi bảng có organization_id và không chứa users', () => {
    for (const m of ['Organization', 'User']) expect(TENANT_SCOPED_MODELS.has(m)).toBe(false);
    for (const m of [
      'Membership',
      'Session',
      'Invitation',
      'AuditLog',
      'JobOutbox',
      'DomainEvent',
      'DomainEventDelivery',
      'FeatureFlag',
      'MetaConnection',
      'FacebookPage',
      'PageGrant',
    ]) {
      expect(TENANT_SCOPED_MODELS.has(m), m).toBe(true);
    }
  });
});

describe('RELATION_FIELDS (DB-01 chặn nested write)', () => {
  it('biết field relation của Membership và Session', () => {
    expect(RELATION_FIELDS.get('Membership')).toEqual(new Set(['organization', 'user', 'pageGrants']));
    expect(RELATION_FIELDS.get('DomainEventDelivery')).toEqual(new Set(['event', 'organization']));
  });
});

describe('repository base helpers', () => {
  const ctx = tenantContext('org-a', null);
  it('assertTenantRow ném khi row thuộc org khác', () => {
    expect(assertTenantRow({ organizationId: 'org-a' }, ctx, 'X')).toEqual({ organizationId: 'org-a' });
    expect(() => assertTenantRow({ organizationId: 'org-b' }, ctx, 'X')).toThrow(TenantViolationError);
  });
  it('clampLimit + toPage', () => {
    expect(clampLimit()).toBe(50);
    expect(clampLimit(999)).toBe(200);
    const rows = [{ id: '1' }, { id: '2' }, { id: '3' }];
    expect(toPage(rows, 2)).toEqual({ data: [{ id: '1' }, { id: '2' }], nextCursor: '2' });
    expect(toPage(rows, 3)).toEqual({ data: rows, nextCursor: null });
  });
});
