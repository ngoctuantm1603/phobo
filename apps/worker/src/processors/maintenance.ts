import {
  DomainEventSystemRepository,
  JobOutboxSystemRepository,
  MediaAssetSystemRepository,
  MfaChallengeSystemRepository,
} from '@phobo/database';
import { systemContext } from '@phobo/shared';
import type { ProcessorContext } from './registry.js';

export async function runMaintenance(
  _payload: unknown,
  ctx: ProcessorContext,
  now = new Date(),
): Promise<void> {
  const sys = systemContext('worker-maintenance');
  const events = await new DomainEventSystemRepository(sys).cleanupRetention(now);
  const repo = new JobOutboxSystemRepository(sys);
  const outbox = await repo.deleteClaimedOlderThan(new Date(now.getTime() - 7 * 24 * 60 * 60_000));
  const mfaChallenges = await new MfaChallengeSystemRepository(sys).deleteExpiredBefore(
    new Date(now.getTime() - 24 * 60 * 60_000),
  );

  const orphanBefore = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
  const mediaRepo = new MediaAssetSystemRepository(sys);
  const orphans = await mediaRepo.listOrphanMedia(orphanBefore);
  let media = 0;
  for (const row of orphans) {
    await ctx.storage.delete(row.storageKey).catch(() => undefined);
    if (row.thumbnailKey) await ctx.storage.delete(row.thumbnailKey).catch(() => undefined);
    media += await mediaRepo.deleteOrphanMedia(row.id, orphanBefore);
  }

  ctx.logger.info(
    {
      deliveries: events.deliveries,
      events: events.events,
      outbox,
      mfaChallenges,
      media,
    },
    'maintenance completed',
  );
}
