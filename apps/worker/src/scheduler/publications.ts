import { FeatureFlagRepository, OrganizationRepository, PublicationSystemRepository } from '@phobo/database';
import { systemContext, tenantContext } from '@phobo/shared';
import type { Logger } from 'pino';
import { recoverStaleProcessingForOrganization } from './processing-recovery.js';

export const PUBLICATION_POLL_MS = 30_000;
const SYSTEM = systemContext('worker:publication-scheduler');

export interface PublicationSchedulerDependencies {
  listActiveOrganizationIds(): Promise<string[]>;
  publishingEnabled(organizationId: string): Promise<boolean>;
  claimDueAndEnqueue(organizationId: string, limit: number, now: Date): Promise<readonly { id: string }[]>;
  recoverStaleProcessing(organizationId: string, now: Date): Promise<number>;
}

const defaultDependencies: PublicationSchedulerDependencies = {
  async listActiveOrganizationIds() {
    return (await new OrganizationRepository(SYSTEM).listActiveIds()).map((organization) => organization.id);
  },
  async publishingEnabled(organizationId) {
    return (await new FeatureFlagRepository(tenantContext(organizationId, null)).get('publishing_enabled'))
      .enabled;
  },
  claimDueAndEnqueue(organizationId, limit, now) {
    return new PublicationSystemRepository(SYSTEM).claimDueAndEnqueue(organizationId, limit, now);
  },
  recoverStaleProcessing: recoverStaleProcessingForOrganization,
};

/** Claim and enqueue are a single database transaction, including on competing scheduler instances. */
export async function scheduleDuePublications(
  logger: Logger,
  now = new Date(),
  dependencies: PublicationSchedulerDependencies = defaultDependencies,
): Promise<number> {
  const organizations = await dependencies.listActiveOrganizationIds();
  const enabled = new Set<string>();
  for (const organizationId of organizations) {
    const recovered = await dependencies.recoverStaleProcessing(organizationId, now);
    if (recovered > 0) {
      logger.warn({ organizationId, recovered }, 'stale publication processing moved to reconcile');
    }
    if (await dependencies.publishingEnabled(organizationId)) enabled.add(organizationId);
  }
  if (enabled.size === 0) return 0;

  // claimDueAndEnqueue performs scheduled -> queued and outbox insertion in one atomic,
  // organization-scoped CTE. Disabled organizations never enter the claim.
  let count = 0;
  for (const organizationId of enabled) {
    const rows = await dependencies.claimDueAndEnqueue(organizationId, 100, now);
    count += rows.length;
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
