import { Prisma } from '../generated/prisma/client.js';
import type { SystemDb } from '../repositories/base.js';

export interface RawJobFailureCount {
  kind: string;
  failed: bigint;
}

/** Raw SQL is isolated in tooling per ARCHITECTURE; repositories expose the typed product API. */
export function queryJobFailureCounts(
  db: SystemDb,
  since: Date,
  organizationId?: string,
): Promise<RawJobFailureCount[]> {
  const org = organizationId ?? null;
  return db.$queryRaw<RawJobFailureCount[]>(Prisma.sql`
    SELECT COALESCE(NULLIF(payload->>'kind', ''), 'unknown') AS kind, COUNT(*)::bigint AS failed
    FROM domain_events
    WHERE type = 'worker.job_failed'
      AND occurred_at >= ${since}
      AND (${org}::uuid IS NULL OR organization_id = ${org}::uuid)
    GROUP BY 1 ORDER BY failed DESC, kind ASC
  `);
}

/** Atomic once-per-local-date claim; caller can use a transaction-backed SystemDb. */
export async function claimNotificationDailyReport(
  db: SystemDb,
  channelId: string,
  organizationId: string,
  localDate: string,
): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    UPDATE notification_channels
    SET daily_report_last_sent_date = CAST(${localDate} AS date), updated_at = NOW()
    WHERE id = CAST(${channelId} AS uuid)
      AND organization_id = CAST(${organizationId} AS uuid)
      AND enabled = TRUE AND daily_report_hour IS NOT NULL
      AND daily_report_last_sent_date IS DISTINCT FROM CAST(${localDate} AS date)
    RETURNING id
  `);
  return rows.length === 1;
}
