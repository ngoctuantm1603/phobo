import { describe, expect, it } from 'vitest';
import { isProcessingStale, PROCESSING_STALE_MS } from './processing-recovery.js';

describe('processing recovery stale threshold', () => {
  it('allows at least fifteen minutes and flips stale exactly at the configured boundary', () => {
    const touchedAt = new Date('2026-11-06T00:00:00.000Z');
    expect(PROCESSING_STALE_MS).toBeGreaterThanOrEqual(15 * 60_000);
    expect(isProcessingStale(touchedAt, new Date(touchedAt.getTime() + PROCESSING_STALE_MS - 1))).toBe(false);
    expect(isProcessingStale(touchedAt, new Date(touchedAt.getTime() + PROCESSING_STALE_MS))).toBe(true);
  });
});
