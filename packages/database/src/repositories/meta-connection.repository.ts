import type { MetaConnection, MetaConnectionStatus, Prisma } from '../generated/prisma/client.js';
import {
  assertTenantRow,
  assertTenantRows,
  clampLimit,
  TenantRepository,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';

export interface CreateMetaConnectionInput {
  connectedByUserId: string;
  providerUserId: string;
  providerAppId: string;
  userTokenEnc: string;
  tokenExpiresAt?: Date | null;
  grantedScopes?: string[];
  status?: MetaConnectionStatus;
  lastCheckedAt?: Date | null;
  lastError?: string | null;
}

export class MetaConnectionRepository extends TenantRepository {
  async listNewest(): Promise<MetaConnection[]> {
    const rows = await this.db.metaConnection.findMany({ orderBy: { createdAt: 'desc' } });
    return assertTenantRows(rows, this.ctx, 'MetaConnection');
  }

  async list(q: CursorQuery = {}): Promise<Page<MetaConnection>> {
    const limit = clampLimit(q.limit);
    const rows = await this.db.metaConnection.findMany({
      where: q.cursor ? { id: { gt: q.cursor } } : {},
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'MetaConnection'), limit);
  }

  async findById(id: string): Promise<MetaConnection | null> {
    const row = await this.db.metaConnection.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'MetaConnection') : null;
  }

  async findByProviderUserId(providerUserId: string): Promise<MetaConnection | null> {
    const row = await this.db.metaConnection.findFirst({ where: { providerUserId } });
    return row ? assertTenantRow(row, this.ctx, 'MetaConnection') : null;
  }

  create(input: CreateMetaConnectionInput): Promise<MetaConnection> {
    return this.db.metaConnection.create({
      data: {
        organizationId: this.organizationId,
        connectedByUserId: input.connectedByUserId,
        providerUserId: input.providerUserId,
        providerAppId: input.providerAppId,
        userTokenEnc: input.userTokenEnc,
        tokenExpiresAt: input.tokenExpiresAt ?? null,
        grantedScopes: input.grantedScopes ?? [],
        status: input.status ?? 'active',
        lastCheckedAt: input.lastCheckedAt ?? null,
        lastError: input.lastError ?? null,
      },
    });
  }

  async update(
    id: string,
    data: Prisma.MetaConnectionUpdateManyMutationInput,
  ): Promise<MetaConnection | null> {
    const updated = await this.db.metaConnection.updateMany({ where: { id }, data });
    return updated.count === 1 ? this.findById(id) : null;
  }

  async setStatus(id: string, status: MetaConnectionStatus): Promise<MetaConnection | null> {
    return this.update(id, { status });
  }

  async transitionStatus(
    id: string,
    from: MetaConnectionStatus[],
    to: MetaConnectionStatus,
    data: Prisma.MetaConnectionUpdateManyMutationInput = {},
  ): Promise<boolean> {
    if (!from.length) return false;
    const updated = await this.db.metaConnection.updateMany({
      where: { id, status: { in: from } },
      data: { ...data, status: to },
    });
    return updated.count === 1;
  }
}
