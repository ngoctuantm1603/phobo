import { describe, expect, it } from 'vitest';
import { chunkInsightRange, metricDateFromEndTime } from './insights-sync.js';

describe('INSIGHTS-01 Graph date normalization', () => {
  it('converts an end_time to the previous local metric day', () => {
    expect(metricDateFromEndTime('2026-11-08T08:00:00+0000', 'Asia/Ho_Chi_Minh').toISOString()).toBe(
      '2026-11-07T00:00:00.000Z',
    );
    expect(metricDateFromEndTime('2026-11-08', 'Asia/Ho_Chi_Minh').toISOString()).toBe(
      '2026-11-08T00:00:00.000Z',
    );
  });

  it('splits 181 calendar days into chunks of at most 90', () => {
    const ranges = chunkInsightRange('2026-01-01', '2026-06-30');
    expect(ranges).toHaveLength(3);
    expect(ranges[0]).toEqual({ since: '2026-01-01', until: '2026-03-31' });
    expect(ranges[1]).toEqual({ since: '2026-04-01', until: '2026-06-29' });
    expect(ranges[2]).toEqual({ since: '2026-06-30', until: '2026-06-30' });
  });
});
