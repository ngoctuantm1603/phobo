import { describe, expect, it } from 'vitest';
import { comparePercent, escapeSpreadsheetCell } from './insights.service.js';

describe('INSIGHTS-01 helpers', () => {
  it('escapes all spreadsheet formula prefixes', () => {
    expect(escapeSpreadsheetCell('=1+1')).toBe("'=1+1");
    expect(escapeSpreadsheetCell('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(escapeSpreadsheetCell('-10+20')).toBe("'-10+20");
    expect(escapeSpreadsheetCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(escapeSpreadsheetCell('safe')).toBe('safe');
  });

  it('calculates previous-period percentage safely', () => {
    expect(comparePercent(70, 30)).toBeCloseTo(133.3333, 3);
    expect(comparePercent(0, 0)).toBeNull();
    expect(comparePercent(null, 10)).toBeNull();
  });
});
