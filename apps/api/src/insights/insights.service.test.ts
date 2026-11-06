import { describe, expect, it } from 'vitest';
import { escapeSpreadsheetFormula } from '@phobo/shared';
import { comparePercent, detectPageAnomaly, previousPeriod } from './insights.service.js';

describe('INSIGHTS-01 helpers', () => {
  it('escapes all spreadsheet formula prefixes', () => {
    expect(escapeSpreadsheetFormula('=1+1')).toBe("'=1+1");
    expect(escapeSpreadsheetFormula('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(escapeSpreadsheetFormula('-10+20')).toBe("'-10+20");
    expect(escapeSpreadsheetFormula('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(escapeSpreadsheetFormula('safe')).toBe('safe');
    expect(escapeSpreadsheetFormula('\tCMD')).toBe("'\tCMD");
    expect(escapeSpreadsheetFormula('\rCMD')).toBe("'\rCMD");
  });

  it('calculates previous-period percentage safely', () => {
    expect(comparePercent(70, 30)).toBeCloseTo(133.3333, 3);
    expect(comparePercent(0, 0)).toBeNull();
    expect(comparePercent(null, 10)).toBeNull();
  });

  it('uses an equal-length non-overlapping preceding period across month boundaries', () => {
    const range = previousPeriod({ from: new Date('2026-11-01'), to: new Date('2026-11-07') });
    expect(range.from.toISOString().slice(0, 10)).toBe('2026-10-25');
    expect(range.to.toISOString().slice(0, 10)).toBe('2026-10-31');
    expect(comparePercent(42, 0)).toBeNull();
  });

  it('detects a 30% decrease with at least five preceding days and uses actual baseline count', () => {
    const page = 'page-1';
    const rows = Array.from({ length: 8 }, (_, index) => ({
      facebookPageId: page,
      metric: 'post_engagements' as const,
      metricDate: new Date(`2026-11-${String(index + 1).padStart(2, '0')}`),
      value: BigInt(index === 7 ? 70 : 100),
    }));
    const anomaly = detectPageAnomaly(rows as never, page, new Date('2026-11-08'));
    expect(anomaly).toMatchObject({ drop: true, metric: 'post_engagements', drop_pct: 30 });
    expect(detectPageAnomaly(rows.slice(2) as never, page, new Date('2026-11-08')).drop).toBe(true);
    expect(detectPageAnomaly(rows.slice(3) as never, page, new Date('2026-11-08')).drop).toBe(false);
  });

  it('flags falling daily followers even without engagement metrics', () => {
    const rows = [
      { facebookPageId: 'a', metric: 'followers_count', metricDate: new Date('2026-11-07'), value: 120n },
      { facebookPageId: 'a', metric: 'followers_count', metricDate: new Date('2026-11-08'), value: 119n },
    ];
    expect(detectPageAnomaly(rows as never, 'a', new Date('2026-11-08')).followers_decrease).toBe(true);
  });
});
