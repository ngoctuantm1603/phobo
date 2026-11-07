import type { Prisma, PublicationAttempt, PublicationAttemptOutcome } from '../generated/prisma/client.js';
import { TenantRepository, assertTenantRow, assertTenantRows } from './base.js';

export interface AppendPublicationAttemptInput {
  publicationId: string;
  attemptNo: number;
  generation: number;
  startedAt?: Date;
  finishedAt?: Date | null;
  outcome?: PublicationAttemptOutcome | null;
  requestSummary?: Prisma.InputJsonValue;
  responseSummary?: Prisma.InputJsonValue;
  providerErrorCode?: string | null;
  providerErrorSubcode?: string | null;
  latencyMs?: number | null;
}

export class PublicationAttemptRepository extends TenantRepository {
  async append(input: AppendPublicationAttemptInput): Promise<PublicationAttempt> {
    const row = await this.db.publicationAttempt.create({
      data: {
        organizationId: this.organizationId,
        publicationId: input.publicationId,
        attemptNo: input.attemptNo,
        generation: input.generation,
        startedAt: input.startedAt ?? new Date(),
        finishedAt: input.finishedAt ?? null,
        outcome: input.outcome ?? null,
        requestSummary: input.requestSummary ?? {},
        responseSummary: input.responseSummary ?? {},
        providerErrorCode: input.providerErrorCode ?? null,
        providerErrorSubcode: input.providerErrorSubcode ?? null,
        latencyMs: input.latencyMs ?? null,
      },
    });
    return assertTenantRow(row, this.ctx, 'PublicationAttempt');
  }

  async list(publicationId: string): Promise<PublicationAttempt[]> {
    const rows = await this.db.publicationAttempt.findMany({
      where: { publicationId },
      orderBy: [{ attemptNo: 'asc' }, { id: 'asc' }],
    });
    return assertTenantRows(rows, this.ctx, 'PublicationAttempt');
  }
}
