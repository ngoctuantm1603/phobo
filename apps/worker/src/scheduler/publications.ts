import {
  FeatureFlagRepository,
  JobOutboxRepository,
  OrganizationRepository,
  PublicationSystemRepository,
  withSystemTx,
} from '@phobo/database';
import { systemContext, tenantContext } from '@phobo/shared';
import type { Logger } from 'pino';

export const PUBLICATION_POLL_MS = 30_000;
const SYSTEM = systemContext('worker:publication-scheduler');

/** Claim and enqueue are a single database transaction, including on competing scheduler instances. */
export async function scheduleDuePublications(logger: Logger, now = new Date()): Promise<number> {
  const organizations = await new OrganizationRepository(SYSTEM).listActiveIds();
  const enabled = new Set<string>();
  for (const { id } of organizations) {
    if ((await new FeatureFlagRepository(tenantContext(id, null)).get('publishing_enabled')).enabled)
      enabled.add(id);
  }
  if (enabled.size === 0) return 0;

  // claimDue is intentionally bounded so each poll holds only a short DB transaction.
  // Disabled organizations are never eligible to publish; the claim helper filters by organization.
  let count = 0;
  for (const organizationId of enabled) {
    const claimed = await withSystemTx(SYSTEM, async (tx) => {
      const rows = await new PublicationSystemRepository(SYSTEM, tx).claimDue(100, now, organizationId);
      const outbox = new JobOutboxRepository(tenantContext(organizationId, null), tx);
      for (const row of rows) {
        await outbox.enqueue({ kind: 'publish', aggregateId: row.id, generation: row.generation });
      }
      return rows.length;
    });
    count += claimed;
  }
  if (count > 0) logger.info({ count }, 'publication scheduler queued due posts');
  return count;
}

export function startPublicationScheduler(logger: Logger): () => void {
  const run = () =>
    void scheduleDuePublications(logger).catch((error: unknown) =>
      logger.error(
        { errorClass: error instanceof Error ? error.name : typeof error },
        'publication scheduler failed',
      ),
    );
  run();
  const timer = setInterval(run, PUBLICATION_POLL_MS);
  return () => clearInterval(timer);
}
