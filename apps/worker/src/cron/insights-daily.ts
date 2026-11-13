import {
  FacebookPageRepository,
  FeatureFlagRepository,
  JobOutboxRepository,
  OrganizationRepository,
} from '@phobo/database';
import { systemContext, tenantContext } from '@phobo/shared';
import type { Queue } from 'bullmq';
import type { OutboxJob } from '../dispatcher/dispatcher.js';

const TZ = 'Asia/Ho_Chi_Minh';
const DAY_MS = 86_400_000;

export function eligibleInsightsPage(page: {
  providerPageId: string;
  archivedAt?: Date | null;
  capabilities: unknown;
}): boolean {
  return (
    !page.providerPageId.startsWith('seed-') &&
    !page.archivedAt &&
    (page.capabilities as { canReadInsights?: boolean } | null)?.canReadInsights === true
  );
}

function dayInVietnam(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const field = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${field('year')}-${field('month')}-${field('day')}`;
}

function previousDay(today: string, offset: number): string {
  return new Date(Date.parse(today + 'T00:00:00.000Z') - offset * DAY_MS).toISOString().slice(0, 10);
}

export interface InsightsDailyDependencies {
  activeOrganizations(): Promise<string[]>;
  enabled(organizationId: string): Promise<boolean>;
  eligiblePages(organizationId: string): Promise<string[]>;
  enqueue(
    organizationId: string,
    pageId: string,
    generation: number,
    since: string,
    until: string,
  ): Promise<void>;
}

const defaults: InsightsDailyDependencies = {
  async activeOrganizations() {
    return (await new OrganizationRepository(systemContext('insights-daily-orgs')).listActiveIds()).map(
      (organization) => organization.id,
    );
  },
  async enabled(organizationId) {
    return (await new FeatureFlagRepository(tenantContext(organizationId, null)).get('insights_sync'))
      .enabled;
  },
  async eligiblePages(organizationId) {
    const pages = await new FacebookPageRepository(tenantContext(organizationId, null)).exportRows({
      status: 'active',
    });
    return pages.filter(eligibleInsightsPage).map((page) => page.id);
  },
  async enqueue(organizationId, pageId, generation, since, until) {
    await new JobOutboxRepository(tenantContext(organizationId, null)).enqueue({
      kind: 'insights_sync',
      aggregateId: pageId,
      generation,
      payload: { pageId, since, until },
    });
  },
};

/** A daily dispatch may be replayed safely: outbox unique(kind, page, generation) prevents duplicate runs. */
export async function scheduleInsightsDaily(
  now = new Date(),
  deps: InsightsDailyDependencies = defaults,
): Promise<number> {
  const today = dayInVietnam(now);
  const generation = Number(today.replaceAll('-', ''));
  const since = previousDay(today, 3);
  const until = previousDay(today, 1);
  let queued = 0;
  for (const org of await deps.activeOrganizations()) {
    if (!(await deps.enabled(org))) continue;
    for (const pageId of await deps.eligiblePages(org)) {
      await deps.enqueue(org, pageId, generation, since, until);
      queued += 1;
    }
  }
  return queued;
}

/** BullMQ repeat in Vietnam time; the job itself only schedules outbox rows, never calls Meta. */
export async function registerInsightsDailyCron(queue: Queue): Promise<void> {
  await queue.upsertJobScheduler(
    'insights-daily',
    { pattern: '0 3 * * *', tz: TZ },
    {
      name: 'insights-daily',
      data: {
        outboxId: 'insights-daily',
        organizationId: '00000000-0000-0000-0000-000000000000',
        kind: 'insights_sync',
        aggregateId: 'insights-daily',
        generation: 1,
        payload: { daily: true },
      } satisfies OutboxJob,
      opts: { removeOnComplete: { age: DAY_MS / 1000 }, attempts: 1 },
    },
  );
}
