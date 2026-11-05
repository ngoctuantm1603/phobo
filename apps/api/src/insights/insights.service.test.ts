import { describe, expect, it } from 'vitest';
import { escapeSpreadsheetFormula } from '@phobo/shared';
import { comparePercent } from './insights.service.js';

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
});
