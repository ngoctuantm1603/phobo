import { describe, expect, it } from 'vitest';
import {
  campaignPlanHash,
  campaignSettingsSchema,
  planCampaign,
  withCrossPromoRateLimit,
} from './campaign-planner.js';

const settings = campaignSettingsSchema.parse({
  timezone: 'Asia/Ho_Chi_Minh',
  schedule: {
    mode: 'fixed_slots',
    startAt: '2026-11-07T00:00:00+07:00',
    endAt: '2026-11-08T00:00:00+07:00',
    slots: ['09:00', '14:00'],
  },
  distribution: 'round_robin',
});

describe('CAMPAIGN-01 deterministic planner', () => {
  it('3 Page × 2 content = 6 schedule items with Vietnam UTC conversion', () => {
    const input = {
      campaignId: 'campaign-1',
      targets: [{ pageId: 'p1' }, { pageId: 'p2' }, { pageId: 'p3' }],
      contents: [{ contentItemId: 'c1' }, { contentItemId: 'c2' }],
      settings,
      now: new Date('2026-11-06T00:00:00.000Z'),
    };
    const plan = planCampaign(input);
    expect(plan).toHaveLength(6);
    expect(plan.map((item) => item.scheduledAtUtc)).toEqual([
      '2026-11-07T02:00:00.000Z',
      '2026-11-07T02:00:00.000Z',
      '2026-11-07T02:00:00.000Z',
      '2026-11-07T07:00:00.000Z',
      '2026-11-07T07:00:00.000Z',
      '2026-11-07T07:00:00.000Z',
    ]);
    expect(planCampaign(input)).toEqual(plan);
    expect(new Set(plan.map(({ pageId, contentItemId }) => pageId + ':' + contentItemId)).size).toBe(6);
  });

  it('plan_hash stable for same resolutions, differs for new content approval/version', () => {
    const plan = planCampaign({
      campaignId: 'campaign-hash',
      targets: [{ pageId: 'p1' }],
      contents: [{ contentItemId: 'c1' }],
      settings,
    });
    const resolved = plan.map((item) => ({ ...item, versionId: 'v1', approvalId: 'a1' }));
    expect(campaignPlanHash(resolved)).toBe(campaignPlanHash([...resolved].reverse()));
    expect(campaignPlanHash(resolved)).not.toBe(
      campaignPlanHash(resolved.map((item) => ({ ...item, versionId: 'v2' }))),
    );
  });

  it('validates interval endAt and restricts duplicate days', () => {
    expect(
      campaignSettingsSchema.safeParse({
        timezone: 'Asia/Ho_Chi_Minh',
        distribution: 'round_robin',
        schedule: { mode: 'interval', startAt: '2026-11-06T00:00:00+07:00', intervalMinutes: 120 },
      }).success,
    ).toBe(false);
    expect(
      campaignSettingsSchema.safeParse({
        timezone: 'Asia/Ho_Chi_Minh',
        distribution: 'round_robin',
        schedule: {
          mode: 'fixed_slots',
          startAt: '2026-11-06T00:00:00+07:00',
          slots: ['09:00'],
          daysOfWeek: [1, 1],
        },
      }).success,
    ).toBe(false);
  });

  it('maxPerPagePerDay and jitter remain deterministic', () => {
    const plan = planCampaign({
      campaignId: 'jitter-campaign',
      targets: [{ pageId: 'p1' }],
      contents: [{ contentItemId: 'c1' }, { contentItemId: 'c2' }],
      settings: {
        ...settings,
        jitterMinutes: 10,
        maxPerPagePerDay: 1,
        schedule: { ...settings.schedule, endAt: '2026-11-09T00:00:00+07:00' },
      },
    });
    expect(plan).toHaveLength(2);
    expect(plan[0]?.scheduledAtUtc.slice(0, 10)).toBe('2026-11-07');
    expect(plan[1]?.scheduledAtUtc.slice(0, 10)).toBe('2026-11-08');
  });

  it('cross_promo luôn giới hạn tối đa một bài mỗi Page nguồn mỗi ngày', () => {
    const plan = planCampaign({
      campaignId: 'cross-promo-rate',
      targets: [{ pageId: 'p1' }],
      contents: [{ contentItemId: 'c1' }, { contentItemId: 'c2' }],
      settings: withCrossPromoRateLimit({
        ...settings,
        maxPerPagePerDay: 99,
        schedule: { ...settings.schedule, endAt: '2026-11-09T00:00:00+07:00' },
      }),
      now: new Date('2026-11-06T00:00:00.000Z'),
    });
    expect(plan).toHaveLength(2);
    expect(plan.map((item) => item.scheduledAtUtc.slice(0, 10))).toEqual(['2026-11-07', '2026-11-08']);
  });

  it('never schedules a jittered post after endAt or outside the selected local weekday', () => {
    const input = {
      campaignId: 'boundary-jitter',
      targets: [{ pageId: 'p1' }],
      contents: [{ contentItemId: 'c1' }],
      settings: {
        ...settings,
        jitterMinutes: 30,
        schedule: {
          ...settings.schedule,
          slots: ['23:59'],
          startAt: '2026-11-07T00:00:00+07:00',
          endAt: '2026-11-07T23:59:00+07:00',
          daysOfWeek: [6],
        },
      },
      now: new Date('2026-11-06T00:00:00.000Z'),
    };
    expect(planCampaign(input)).toEqual([]);
    expect(planCampaign(input)).toEqual(planCampaign(input));
  });
});
