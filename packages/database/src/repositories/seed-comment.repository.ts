import type { SeedComment, SeedCommentStatus } from '../generated/prisma/client.js';
import { TenantRepository, assertTenantRow, assertTenantRows } from './base.js';

export interface CreateSeedCommentInput {
  publicationId: string;
  sortOrder: number;
  body: string;
}

export class SeedCommentRepository extends TenantRepository {
  async create(input: CreateSeedCommentInput): Promise<SeedComment> {
    const row = await this.db.seedComment.create({
      data: { organizationId: this.organizationId, ...input },
    });
    return assertTenantRow(row, this.ctx, 'SeedComment');
  }

  async list(publicationId: string): Promise<SeedComment[]> {
    const rows = await this.db.seedComment.findMany({
      where: { publicationId },
      orderBy: { sortOrder: 'asc' },
    });
    return assertTenantRows(rows, this.ctx, 'SeedComment');
  }

  async transition(
    id: string,
    from: SeedCommentStatus,
    to: SeedCommentStatus,
    patch: {
      providerCommentId?: string | null;
      error?: string | null;
    } = {},
  ): Promise<boolean> {
    const result = await this.db.seedComment.updateMany({
      where: { id, status: from },
      data: { ...patch, status: to },
    });
    return result.count === 1;
  }
}
