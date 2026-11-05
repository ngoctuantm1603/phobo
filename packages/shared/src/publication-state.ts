export const PublicationStatuses = [
  'scheduled',
  'queued',
  'processing',
  'published',
  'failed_retryable',
  'failed_permanent',
  'unknown',
  'reconciling',
  'needs_review',
  'cancelled',
] as const;

export type PublicationStatus = (typeof PublicationStatuses)[number];

const transitions: Record<PublicationStatus, readonly PublicationStatus[]> = {
  scheduled: ['queued', 'cancelled'],
  queued: ['processing', 'cancelled'],
  processing: ['published', 'failed_retryable', 'failed_permanent', 'unknown'],
  published: [],
  failed_retryable: ['scheduled', 'queued', 'cancelled'],
  failed_permanent: [],
  unknown: ['reconciling'],
  reconciling: ['published', 'unknown', 'needs_review'],
  needs_review: ['scheduled', 'cancelled'],
  cancelled: [],
};

export function allowedPublicationTransitions(from: PublicationStatus): readonly PublicationStatus[] {
  return transitions[from];
}

export function canTransitionPublication(from: PublicationStatus, to: PublicationStatus): boolean {
  return transitions[from].includes(to);
}

export const PUBLISH_RETRY_MINUTES = [1, 5, 15, 60, 240] as const;
export const RECONCILE_RETRY_MINUTES = [1, 5, 15] as const;

/** Attempt numbers are one-based; null means the retry budget is exhausted. */
export function publicationRetryDelayMs(attemptNo: number): number | null {
  if (!Number.isInteger(attemptNo) || attemptNo < 1) return null;
  const minutes = PUBLISH_RETRY_MINUTES[attemptNo - 1];
  return minutes === undefined ? null : minutes * 60_000;
}

export function reconcileRetryDelayMs(attemptNo: number): number | null {
  if (!Number.isInteger(attemptNo) || attemptNo < 1) return null;
  const minutes = RECONCILE_RETRY_MINUTES[attemptNo - 1];
  return minutes === undefined ? null : minutes * 60_000;
}
