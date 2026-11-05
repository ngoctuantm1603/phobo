import { describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import { scheduleDuePublications, type PublicationSchedulerDependencies } from './publications.js';

function logger(): Logger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger;
}

describe('publication scheduler', () => {
  it('never claims organizations with publishing disabled', async () => {
    const claim = vi.fn(async () => [{ id: 'publication-1' }]);
    const dependencies: PublicationSchedulerDependencies = {
      listActiveOrganizationIds: async () => ['org-enabled', 'org-disabled'],
      publishingEnabled: async (organizationId) => organizationId === 'org-enabled',
      claimDueAndEnqueue: claim,
      recoverStaleProcessing: vi.fn(async () => 0),
    };
    const now = new Date('2026-11-06T00:00:00.000Z');

    await expect(scheduleDuePublications(logger(), now, dependencies)).resolves.toBe(1);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenCalledWith('org-enabled', 100, now);
  });

  it('skips claiming entirely when every active organization is disabled', async () => {
    const claim = vi.fn(async () => [{ id: 'unexpected' }]);
    const dependencies: PublicationSchedulerDependencies = {
      listActiveOrganizationIds: async () => ['org-disabled'],
      publishingEnabled: async () => false,
      claimDueAndEnqueue: claim,
      recoverStaleProcessing: vi.fn(async () => 0),
    };

    await expect(scheduleDuePublications(logger(), new Date(), dependencies)).resolves.toBe(0);
    expect(claim).not.toHaveBeenCalled();
  });

  it('recovers stale processing even while publishing is disabled', async () => {
    const recover = vi.fn(async () => 1);
    const claim = vi.fn(async () => []);
    const dependencies: PublicationSchedulerDependencies = {
      listActiveOrganizationIds: async () => ['org-disabled'],
      publishingEnabled: async () => false,
      claimDueAndEnqueue: claim,
      recoverStaleProcessing: recover,
    };
    const now = new Date('2026-11-06T00:00:00.000Z');

    await expect(scheduleDuePublications(logger(), now, dependencies)).resolves.toBe(0);
    expect(recover).toHaveBeenCalledWith('org-disabled', now);
    expect(claim).not.toHaveBeenCalled();
  });
});
