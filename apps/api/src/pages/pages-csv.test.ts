import { describe, expect, it } from 'vitest';
import { buildPagesCsv } from './pages-csv.js';

describe('buildPagesCsv', () => {
  it('ghi UTF-8 BOM, escape Excel CSV và giữ cột theo contract', () => {
    const csv = buildPagesCsv([
      {
        id: 'p1',
        name: 'Page "Một", Hà Nội',
        provider_page_id: 'meta-1',
        brand: { name: 'Brand A' },
        groups: [{ name: 'Miền Bắc' }, { name: 'VIP' }],
        tags: [{ name: 'Bán lẻ' }],
        status: 'active',
        capabilities: { canPublish: true, canReadInsights: false, followers: 1234 },
        imported_at: '2026-11-05T12:00:00.000Z',
      },
    ]);

    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"id","name","provider_page_id","brand","groups","tags","status"');
    expect(csv).toContain('"Page ""Một"", Hà Nội"');
    expect(csv).toContain('"Miền Bắc; VIP"');
    expect(csv).toContain('"true","false","1234"');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('prefix dấu nháy đơn cho ô có thể bị spreadsheet formula injection', () => {
    const csv = buildPagesCsv([
      {
        id: '=1+1',
        name: '+SUM(A1:A2)',
        provider_page_id: '-2',
        brand: { name: '@cmd' },
        groups: [{ name: '\tgroup' }],
        tags: [{ name: '\rtag' }],
        status: 'active',
        imported_at: '2026-11-05T12:00:00.000Z',
      },
    ]);

    expect(csv).toContain('"\'=1+1"');
    expect(csv).toContain('"\'+SUM(A1:A2)"');
    expect(csv).toContain('"\'-2"');
    expect(csv).toContain('"\'@cmd"');
    expect(csv).toContain('"\'\tgroup"');
    expect(csv).toContain('"\'\rtag"');
  });
});
