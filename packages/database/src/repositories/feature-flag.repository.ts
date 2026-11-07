import type { FeatureFlag, Prisma } from '../generated/prisma/client.js';
import { getFeatureFlagDefault } from '@phobo/shared';
import { SystemRepository, TenantRepository } from './base.js';
import { createSystemClient } from '../tenant-client.js';

export interface FlagValue {
  key: string;
  enabled: boolean;
  payload: Prisma.JsonValue;
  scope: 'organization' | 'global' | 'default';
}

/** Tenant: đọc flag của org, fallback global (organization_id IS NULL), fallback registry default. */
export class FeatureFlagRepository extends TenantRepository {
  async get(key: string): Promise<FlagValue> {
    const own = await this.db.featureFlag.findFirst({ where: { key } });
    if (own) return { key, enabled: own.enabled, payload: own.payload, scope: 'organization' };
    // Global flag không có organization_id → nằm ngoài tenant scope, đọc có chủ đích qua system client.
    const global = await createSystemClient({
      kind: 'system',
      reason: 'feature-flag-global-read',
    }).featureFlag.findFirst({
      where: { key, organizationId: null },
    });
    if (global) return { key, enabled: global.enabled, payload: global.payload, scope: 'global' };
    return { key, enabled: getFeatureFlagDefault(key) ?? false, payload: {}, scope: 'default' };
  }

  async set(key: string, enabled: boolean, payload: Prisma.InputJsonValue = {}): Promise<FeatureFlag> {
    const existing = await this.db.featureFlag.findFirst({ where: { key } });
    if (existing) {
      return this.db.featureFlag.update({ where: { id: existing.id }, data: { enabled, payload } });
    }
    return this.db.featureFlag.create({
      data: { organizationId: this.organizationId, key, enabled, payload },
    });
  }
}

/** System: flag global (organization_id NULL). Partial unique (key) WHERE organization_id IS NULL chặn trùng. */
export class FeatureFlagSystemRepository extends SystemRepository {
  getGlobal(key: string): Promise<FeatureFlag | null> {
    return this.db.featureFlag.findFirst({ where: { key, organizationId: null } });
  }

  async setGlobal(key: string, enabled: boolean, payload: Prisma.InputJsonValue = {}): Promise<FeatureFlag> {
    const existing = await this.db.featureFlag.findFirst({ where: { key, organizationId: null } });
    if (existing) {
      return this.db.featureFlag.update({ where: { id: existing.id }, data: { enabled, payload } });
    }
    return this.db.featureFlag.create({ data: { key, enabled, payload, organizationId: null } });
  }

  listGlobal(): Promise<FeatureFlag[]> {
    return this.db.featureFlag.findMany({ where: { organizationId: null }, orderBy: { key: 'asc' } });
  }
}
