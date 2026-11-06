import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime } from './format';

const featureSources = import.meta.glob(['../features/**/*.{ts,tsx}', '!../features/**/*.test.{ts,tsx}'], {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

describe('WEB-03 date formatting guard', () => {
  it('không dùng locale formatting trực tiếp trong features', () => {
    const offenders = Object.entries(featureSources)
      .filter(([, source]) => /\.toLocale(?:String|DateString)\s*\(/.test(source))
      .map(([path]) => path)
      .sort();
    expect(offenders).toEqual([]);
  });

  it('format helper dùng định dạng vi-VN ổn định', () => {
    expect(formatDate('2026-11-06T00:00:00.000Z')).toBe('06/11/2026');
    expect(formatDateTime('2026-11-06T00:00:00.000Z')).toContain('06/11/2026');
  });
});
