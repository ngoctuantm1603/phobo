import {
  JobOutboxRepository,
  PublicationAttemptRepository,
  PublicationRepository,
  withTenantTx,
} from '@phobo/database';
import { tenantContext } from '@phobo/shared';

export const PROCESSING_STALE_MS = 15 * 60_000;

export interface ProcessingPublicationSnapshot {
  id: string;
  organizationId: string;
  generation: number;
  attemptsCount: number;
  updatedAt: Date;
}

export function isProcessingStale(updatedAt: Date, now = new Date()): boolean {
  return now.getTime() - updatedAt.getTime() >= PROCESSING_STALE_MS;
}

/**
 * A stale `processing` row means the previous worker may have sent the request.
 * Never publish it again. Fence the row to `unknown`, record one immutable
 * sent_unknown attempt, and enqueue reconcile in the same tenant transaction.
 */
export async function recoverProcessingPublication(
  row: ProcessingPublicationSnapshot,
  now = new Date(),
): Promise<boolean> {
  const org = tenantContext(row.organizationId, null);
  return withTenantTx(org, async (tx) => {
    const publications = new PublicationRepository(org, tx);
    const staleBefore = new Date(now.getTime() - PROCESSING_STALE_MS);
    const moved = await publications.transitionStaleProcessing(row.id, staleBefore, 'unknown', {
      attemptsCount: row.attemptsCount + 1,
      lastErrorClass: 'SENT_UNKNOWN',
      lastErrorMessage: 'STALE_PROCESSING_RECOVERY',
    });
    if (!moved) return false;

    await new PublicationAttemptRepository(org, tx).append({
      publicationId: row.id,
      attemptNo: row.attemptsCount + 1,
      generation: row.generation,
      startedAt: row.updatedAt,
      finishedAt: now,
      outcome: 'sent_unknown',
      requestSummary: { recoveredFromProcessing: true },
      responseSummary: { class: 'SENT_UNKNOWN', reason: 'STALE_PROCESSING_RECOVERY' },
    });
    await new JobOutboxRepository(org, tx).enqueue({
      kind: 'reconcile',
      aggregateId: row.id,
      generation: 1,
      availableAt: now,
    });
    return true;
  });
}

export async function recoverStaleProcessingForOrganization(
  organizationId: string,
  now = new Date(),
): Promise<number> {
  const org = tenantContext(organizationId, null);
  const repo = new PublicationRepository(org);
  let cursor: string | undefined;
  let recovered = 0;
  do {
    const page = await repo.list({ status: 'processing', limit: 200, cursor });
    for (const row of page.data) {
      if (isProcessingStale(row.updatedAt, now) && (await recoverProcessingPublication(row, now)))
        recovered += 1;
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return recovered;
}
