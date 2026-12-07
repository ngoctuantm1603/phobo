import {
  FacebookPageRepository,
  FeatureFlagRepository,
  InsightSyncRunRepository,
  JobOutboxRepository,
  MetaConnectionRepository,
  PageMetricSnapshotRepository,
  withTenantTx,
} from '@phobo/database';
import { MetaApiError, metaErrorLogFields, type InternalMetric, type MetricPoint } from '@phobo/meta-adapter';
import { tenantContext } from '@phobo/shared';
import type { OutboxJob } from '../dispatcher/dispatcher.js';
import { markConnectionNeedsReconnect } from '../meta-connection.js';
import type { ProcessorContext } from './registry.js';
import { scheduleInsightsDaily } from '../cron/insights-daily.js';

const METRICS: InternalMetric[] = ['post_engagements', 'media_views', 'media_views_unique'];
const DAY_MS = 86_400_000;
const BACKOFF_MS = [5, 15, 60].map((minutes) => minutes * 60_000);

export function metricDateFromEndTime(value: string, timezone: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(value + 'T00:00:00.000Z');
  const end = new Date(value);
  if (!Number.isFinite(end.getTime())) throw new RangeError('Invalid Graph metric end_time');
  const shifted = new Date(end.getTime() - DAY_MS);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted);
  const field = (type: string) => parts.find((part) => part.type === type)?.value;
  return new Date(`${field('year')}-${field('month')}-${field('day')}T00:00:00.000Z`);
}

/** Inclusive local calendar range cut into at most 90-day Graph calls. */
export function chunkInsightRange(
  since: string,
  until: string,
  maxDays = 90,
): Array<{ since: string; until: string }> {
  const start = Date.parse(since + 'T00:00:00.000Z');
  const end = Date.parse(until + 'T00:00:00.000Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || maxDays < 1) {
    throw new RangeError('Invalid insights range');
  }
  const chunks: Array<{ since: string; until: string }> = [];
  for (let cursor = start; cursor <= end; cursor += maxDays * DAY_MS) {
    chunks.push({
      since: new Date(cursor).toISOString().slice(0, 10),
      until: new Date(Math.min(end, cursor + (maxDays - 1) * DAY_MS)).toISOString().slice(0, 10),
    });
  }
  return chunks;
}

function jobInput(job: OutboxJob): {
  pageId: string;
  since: string;
  until: string;
  attempt: number;
  baseGeneration: number;
  runId?: string;
} {
  const payload = job.payload as Record<string, unknown>;
  if (
    typeof payload.pageId !== 'string' ||
    typeof payload.since !== 'string' ||
    typeof payload.until !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(payload.since) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(payload.until)
  ) {
    throw new Error('Invalid insights_sync outbox payload');
  }
  return {
    pageId: payload.pageId,
    since: payload.since,
    until: payload.until,
    attempt: typeof payload.attempt === 'number' ? Math.max(0, Math.trunc(payload.attempt)) : 0,
    baseGeneration: typeof payload.baseGeneration === 'number' ? payload.baseGeneration : job.generation,
    ...(typeof payload.runId === 'string' ? { runId: payload.runId } : {}),
  };
}

export async function processInsightsSync(job: OutboxJob, ctx: ProcessorContext): Promise<void> {
  if ((job.payload as Record<string, unknown>)?.daily === true) {
    const count = await scheduleInsightsDaily();
    ctx.logger.info({ count }, 'insights daily enqueue complete');
    return;
  }
  const input = jobInput(job);
  const org = tenantContext(job.organizationId, null);
  if (!(await new FeatureFlagRepository(org).get('insights_sync')).enabled) return;

  const pages = new FacebookPageRepository(org);
  const page = await pages.findById(input.pageId);
  if (!page || page.providerPageId.startsWith('seed-') || page.status !== 'active') return;
  const connection = await new MetaConnectionRepository(org).findById(page.metaConnectionId);
  if (!connection || connection.status !== 'active') return;
  const runs = new InsightSyncRunRepository(org);
  const runId =
    input.runId ??
    (
      await runs.create({
        facebookPageId: page.id,
        rangeStart: new Date(input.since + 'T00:00:00.000Z'),
        rangeEnd: new Date(input.until + 'T00:00:00.000Z'),
      })
    ).id;
  const capability = (page.capabilities as { canReadInsights?: boolean } | null)?.canReadInsights === true;
  if (!capability || page.status !== 'active') {
    await runs.finish(runId, { status: 'failed', error: 'CAPABILITY_MISSING' });
    return;
  }

  try {
    if (!ctx.adapter) throw new MetaApiError('NOT_SENT', 'META_ADAPTER_UNAVAILABLE');
    const token = await ctx.secrets.reveal(page.pageTokenEnc, {
      organizationId: org.organizationId,
      capability: 'insights',
      resourceType: 'facebook_pages',
      resourceId: page.id,
      aadField: 'page_token',
    });
    const organization = await ctx.systemDb.organizations.findById(org.organizationId);
    const timezone = organization?.timezone ?? 'Asia/Ho_Chi_Minh';
    const followers = await ctx.adapter.getPageSnapshot(token, page.providerPageId);
    const collected: MetricPoint[] = [];
    let partial = false;
    for (const range of chunkInsightRange(input.since, input.until)) {
      collected.push(
        ...(await ctx.adapter.getPageInsights(token, page.providerPageId, METRICS, range, undefined, () => {
          partial = true;
        })),
      );
    }
    const today = new Date().toISOString().slice(0, 10);
    const snapshots = [
      {
        facebookPageId: page.id,
        metric: 'followers_count' as const,
        period: 'lifetime' as const,
        metricDate: new Date(today + 'T00:00:00.000Z'),
        value: followers.followers,
      },
      ...collected.map((point) => ({
        facebookPageId: page.id,
        metric: point.metric,
        period: point.period,
        metricDate: metricDateFromEndTime(point.date, timezone),
        value: point.value,
      })),
    ];
    await new PageMetricSnapshotRepository(org).upsertMany(snapshots);
    // The existing DB enum has no partial state; preserve successful snapshots and mark the warning.
    await runs.finish(runId, { status: 'ok', ...(partial ? { error: 'PARTIAL_METRICS' } : {}) });
    ctx.logger.info({ pageId: page.id, metrics: snapshots.length }, 'insights sync complete');
  } catch (error) {
    const errorClass = error instanceof MetaApiError ? error.kind : 'FATAL';
    await withTenantTx(org, async (tx) => {
      await new InsightSyncRunRepository(org, tx).finish(runId, {
        status: 'failed',
        error: errorClass,
      });
      if (errorClass === 'PERMISSION') {
        await markConnectionNeedsReconnect(org, tx, page.metaConnectionId, {
          pageId: page.id,
          pageStatus: error instanceof MetaApiError && error.code === 190 ? 'disconnected' : 'limited',
          lastError: error instanceof MetaApiError && error.code === 190 ? 'token_190' : 'permission',
        });
      } else if ((errorClass === 'NOT_SENT' || errorClass === 'SENT_UNKNOWN') && input.attempt < 3) {
        const delay = BACKOFF_MS[input.attempt] ?? BACKOFF_MS[2]!;
        await new JobOutboxRepository(org, tx).enqueue({
          kind: 'insights_sync',
          aggregateId: page.id,
          generation: input.baseGeneration * 10 + input.attempt + 1,
          payload: {
            pageId: input.pageId,
            since: input.since,
            until: input.until,
            baseGeneration: input.baseGeneration,
            attempt: input.attempt + 1,
          },
          availableAt: new Date(Date.now() + delay),
        });
      }
    });
    ctx.logger.warn(
      {
        pageId: page.id,
        errorClass,
        attempt: input.attempt,
        ...(error instanceof MetaApiError ? metaErrorLogFields(error, 'insights_sync') : {}),
      },
      'insights sync failed',
    );
  }
}
