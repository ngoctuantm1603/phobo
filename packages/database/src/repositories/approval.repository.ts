import type { Approval, ApprovalDecision } from '../generated/prisma/client.js';
import { TenantRepository, assertTenantRow, assertTenantRows } from './base.js';

export interface CreateApprovalInput {
  contentItemId: string;
  contentVersionId: string;
  decision: ApprovalDecision;
  note?: string | null;
  decidedBy: string;
}

export class ApprovalRepository extends TenantRepository {
  async create(input: CreateApprovalInput): Promise<Approval> {
    const row = await this.db.approval.create({
      data: {
        organizationId: this.organizationId,
        contentItemId: input.contentItemId,
        contentVersionId: input.contentVersionId,
        decision: input.decision,
        note: input.note ?? null,
        decidedBy: input.decidedBy,
      },
    });
    return assertTenantRow(row, this.ctx, 'Approval');
  }

  async latestForVersion(contentVersionId: string): Promise<Approval | null> {
    const row = await this.db.approval.findFirst({
      where: { contentVersionId },
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
    });
    return row ? assertTenantRow(row, this.ctx, 'Approval') : null;
  }

  async listByItem(contentItemId: string): Promise<Approval[]> {
    const rows = await this.db.approval.findMany({
      where: { contentItemId },
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
    });
    return assertTenantRows(rows, this.ctx, 'Approval');
  }
}
