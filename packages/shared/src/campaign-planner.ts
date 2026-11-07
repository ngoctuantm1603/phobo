import { createHash } from 'node:crypto';
import { z } from 'zod';

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const isoDatetime = z.string().datetime({ offset: true });

export const campaignSettingsSchema = z
  .object({
    timezone: z.string().trim().min(1).default('Asia/Ho_Chi_Minh'),
    schedule: z
      .object({
        mode: z.enum(['fixed_slots', 'interval']),
        slots: z.array(localTime).min(1).max(48).optional(),
        intervalMinutes: z.number().int().min(15).max(10_080).optional(),
        daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
        startAt: isoDatetime,
        endAt: isoDatetime.optional(),
      })
      .strict()
      .superRefine((value, ctx) => {
        if (value.mode === 'fixed_slots' && !value.slots?.length) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['slots'], message: 'Cần ít nhất một slot' });
        }
        if (value.mode === 'interval' && !value.intervalMinutes) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['intervalMinutes'],
            message: 'Interval phải có intervalMinutes',
          });
        }
        if (value.mode === 'interval' && !value.endAt) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['endAt'],
            message: 'Interval phải có endAt',
          });
        }
        if (value.endAt && Date.parse(value.endAt) <= Date.parse(value.startAt)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endAt'], message: 'endAt phải sau startAt' });
        }
      }),
    distribution: z.enum(['round_robin', 'all_contents_each_page']),
    jitterMinutes: z.number().int().min(0).max(30).default(0),
    maxPerPagePerDay: z.number().int().min(1).max(1000).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value.timezone });
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['timezone'], message: 'Timezone không hợp lệ' });
    }
    if (
      value.schedule.daysOfWeek &&
      new Set(value.schedule.daysOfWeek).size !== value.schedule.daysOfWeek.length
    ) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['schedule', 'daysOfWeek'], message: 'Ngày trùng' });
    }
  });

export type CampaignSettings = z.infer<typeof campaignSettingsSchema>;

export function withCrossPromoRateLimit(settings: CampaignSettings): CampaignSettings {
  return { ...settings, maxPerPagePerDay: 1 };
}

export interface CampaignPlanTarget {
  pageId: string;
}

export interface CampaignPlanContent {
  contentItemId: string;
}

export interface CampaignPlanItem {
  pageId: string;
  contentItemId: string;
  scheduledAtUtc: string;
}

export interface CampaignResolvedPlanItem extends CampaignPlanItem {
  versionId: string;
  approvalId: string;
  renderedBody?: string | null;
  renderedLink?: string | null;
}

interface CampaignPlannerInput {
  campaignId: string;
  targets: CampaignPlanTarget[];
  contents: CampaignPlanContent[];
  settings: CampaignSettings;
  now?: Date;
}

/**
 * Pure deterministic planner. Every page × content pair appears once.
 * Round-robin rotates the content order per page; all_contents_each_page
 * preserves the supplied content order. No database reads or writes.
 */
export function planCampaign(input: CampaignPlannerInput): CampaignPlanItem[] {
  const settings = campaignSettingsSchema.parse(input.settings);
  const targets = unique(input.targets.map((row) => row.pageId));
  const contents = unique(input.contents.map((row) => row.contentItemId));
  if (targets.length === 0 || contents.length === 0) return [];
  const start = new Date(settings.schedule.startAt);
  const end = settings.schedule.endAt
    ? new Date(settings.schedule.endAt)
    : new Date(start.getTime() + 90 * 86_400_000);
  const now = input.now ?? new Date(0);
  const validSlots = makeSlots(start, end, settings, now);
  const plans: CampaignPlanItem[] = [];
  const pageDailyCounts = new Map<string, number>();
  const maxPerDay = settings.maxPerPagePerDay ?? 1000;

  targets.forEach((pageId, pageIndex) => {
    const order =
      settings.distribution === 'round_robin'
        ? [...contents.slice(pageIndex % contents.length), ...contents.slice(0, pageIndex % contents.length)]
        : contents;
    let position = 0;
    for (const contentItemId of order) {
      let selected: Date | null = null;
      const offset = deterministicJitter(input.campaignId, pageId, contentItemId, settings.jitterMinutes);
      while (position < validSlots.length) {
        const slot = validSlots[position++]!;
        const jittered = new Date(slot.getTime() + offset * 60_000);
        if (jittered > end || jittered < now) continue;
        if (!allowedWeekday(jittered, settings.timezone, settings.schedule.daysOfWeek)) continue;
        const key = pageId + ':' + localDayKey(jittered, settings.timezone);
        const count = pageDailyCounts.get(key) ?? 0;
        if (count >= maxPerDay) continue;
        pageDailyCounts.set(key, count + 1);
        selected = jittered;
        break;
      }
      if (!selected) break;
      plans.push({
        pageId,
        contentItemId,
        scheduledAtUtc: selected.toISOString(),
      });
    }
  });

  return plans.sort(
    (a, b) =>
      a.scheduledAtUtc.localeCompare(b.scheduledAtUtc) ||
      a.pageId.localeCompare(b.pageId) ||
      a.contentItemId.localeCompare(b.contentItemId),
  );
}

/** Stable SHA-256 of frozen planned posts and their exact approvals. */
export function campaignPlanHash(items: CampaignResolvedPlanItem[]): string {
  const normalized = items
    .map(({ pageId, contentItemId, scheduledAtUtc, versionId, approvalId, renderedBody, renderedLink }) => ({
      pageId,
      contentItemId,
      scheduledAtUtc,
      versionId,
      approvalId,
      ...(renderedBody !== undefined ? { renderedBody } : {}),
      ...(renderedLink !== undefined ? { renderedLink } : {}),
    }))
    .sort(
      (a, b) =>
        a.scheduledAtUtc.localeCompare(b.scheduledAtUtc) ||
        a.pageId.localeCompare(b.pageId) ||
        a.contentItemId.localeCompare(b.contentItemId),
    );
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function deterministicJitter(
  campaignId: string,
  pageId: string,
  contentId: string,
  maxMinutes: number,
): number {
  if (maxMinutes === 0) return 0;
  const digest = createHash('sha256').update([campaignId, pageId, contentId].join(':')).digest();
  return digest.readUInt32BE(0) % (maxMinutes + 1);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function makeSlots(start: Date, end: Date, settings: CampaignSettings, now: Date): Date[] {
  const output: Date[] = [];
  const { schedule, timezone } = settings;
  if (schedule.mode === 'interval') {
    const step = (schedule.intervalMinutes ?? 120) * 60_000;
    for (let t = start.getTime(); t <= end.getTime() && output.length < 100_000; t += step) {
      const candidate = new Date(t);
      if (candidate >= now && allowedWeekday(candidate, timezone, schedule.daysOfWeek))
        output.push(candidate);
    }
    return output;
  }
  const startDay = localDayKey(start, timezone);
  const endDay = localDayKey(end, timezone);
  const firstDayUtc = Date.parse(startDay + 'T00:00:00.000Z');
  const lastDayUtc = Date.parse(endDay + 'T00:00:00.000Z');
  for (let day = firstDayUtc; day <= lastDayUtc && output.length < 100_000; day += 86_400_000) {
    const ymd = new Date(day).toISOString().slice(0, 10);
    for (const slot of [...(schedule.slots ?? [])].sort()) {
      const candidate = utcFromLocal(ymd, slot, timezone);
      if (
        candidate >= start &&
        candidate <= end &&
        candidate >= now &&
        allowedWeekday(candidate, timezone, schedule.daysOfWeek)
      ) {
        output.push(candidate);
      }
    }
  }
  return output.sort((a, b) => a.getTime() - b.getTime());
}

function zonedParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (name: string) => Number(parts.find((part) => part.type === name)?.value ?? '0');
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
  };
}

function localDayKey(date: Date, timezone: string): string {
  const value = zonedParts(date, timezone);
  return [value.year, String(value.month).padStart(2, '0'), String(value.day).padStart(2, '0')].join('-');
}

function utcFromLocal(day: string, slot: string, timezone: string): Date {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const [hour, minute] = slot.split(':').map(Number) as [number, number];
  const naiveUtc = Date.UTC(year, month - 1, date, hour, minute);
  let candidate = naiveUtc;
  for (let i = 0; i < 3; i++) {
    const parts = zonedParts(new Date(candidate), timezone);
    const represented = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    candidate += naiveUtc - represented;
  }
  return new Date(candidate);
}

function allowedWeekday(date: Date, timezone: string, allowed: number[] | undefined): boolean {
  if (!allowed?.length) return true;
  const local = localDayKey(date, timezone);
  const sundayBased = new Date(local + 'T00:00:00.000Z').getUTCDay();
  const mondayBased = sundayBased === 0 ? 7 : sundayBased;
  return allowed.includes(mondayBased);
}
