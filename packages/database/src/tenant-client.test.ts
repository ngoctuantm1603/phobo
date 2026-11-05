import { describe, expect, it } from 'vitest';
import { TENANT_SCOPED_MODELS } from './tenant-client.js';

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
    ]) {
      expect(TENANT_SCOPED_MODELS.has(m), m).toBe(true);
    }
  });
});
