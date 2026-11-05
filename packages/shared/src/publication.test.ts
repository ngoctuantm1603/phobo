import { describe, expect, it } from 'vitest';
import { publicationFingerprint, normalizePublicationBody } from './fingerprint.js';
import {
  PublicationStatuses,
  canTransitionPublication,
  publicationRetryDelayMs,
  reconcileRetryDelayMs,
} from './publication-state.js';

describe('publication fingerprint', () => {
  const base = { pageId: 'page', contentType: 'photo', media: [{ sha256: 'A1' }, { sha256: 'B2' }] };
  it('normalizes body whitespace and Unicode without changing the hash', () => {
    expect(normalizePublicationBody(' a\n\t b ')).toBe('a b');
    expect(publicationFingerprint({ ...base, body: ' cafe\u0301   X ' })).toBe(
      publicationFingerprint({ ...base, body: 'café X' }),
    );
  });
  it('is deterministic but preserves media order and page identity', () => {
    const initial = publicationFingerprint({ ...base, body: 'hello' });
    expect(initial).toMatch(/^[a-f0-9]{64}$/);
    expect(initial).toBe(publicationFingerprint({ ...base, body: 'hello' }));
    expect(initial).not.toBe(
      publicationFingerprint({ ...base, media: [...base.media].reverse(), body: 'hello' }),
    );
    expect(initial).not.toBe(publicationFingerprint({ ...base, pageId: 'other', body: 'hello' }));
  });
});

describe('publication transitions and retry budgets', () => {
  it('contains exactly the ten statuses with final published and cancelled states', () => {
    expect(PublicationStatuses).toHaveLength(10);
    for (const status of PublicationStatuses) {
      expect(canTransitionPublication(status, status)).toBe(false);
      expect(canTransitionPublication('published', status)).toBe(false);
      expect(canTransitionPublication('cancelled', status)).toBe(false);
    }
    expect(canTransitionPublication('queued', 'processing')).toBe(true);
    expect(canTransitionPublication('unknown', 'queued')).toBe(false);
    expect(canTransitionPublication('reconciling', 'needs_review')).toBe(true);
  });
  it('backs off 1/5/15/60/240 and 1/5/15 minutes', () => {
    expect([1, 2, 3, 4, 5, 6].map(publicationRetryDelayMs)).toEqual([
      60_000,
      300_000,
      900_000,
      3_600_000,
      14_400_000,
      null,
    ]);
    expect([1, 2, 3, 4].map(reconcileRetryDelayMs)).toEqual([60_000, 300_000, 900_000, null]);
  });
});
