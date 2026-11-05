import { DomainEventSystemRepository, JobOutboxSystemRepository } from '@phobo/database';
import { systemContext } from '@phobo/shared';
import type { ProcessorContext } from './registry.js';

export async function runMaintenance(_payload: unknown, ctx: ProcessorContext, now = new Date()): Promise<void> {
  const sys = systemContext('worker-maintenance');
  const events = await new DomainEventSystemRepository(sys).cleanupRetention(now);
  const outbox = await new JobOutboxSystemRepository(sys).deleteClaimedOlderThan(
    new Date(now.getTime() - 7 * 24 * 60 * 60_000),
  );

  const orphanBefore = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
  const orphans = await ctx.systemDb.mediaAsset.findMany({
    where: { deletedAt: { lt: orphanBefore } },
    select: { id: true, storageKey: true, thumbnailKey: true },
    take: 500,
  });
  let media = 0;
  for (const row of orphans) {
    await ctx.storage.delete(row.storageKey).catch(() => undefined);
    if (row.thumbnailKey) await ctx.storage.delete(row.thumbnailKey).catch(() => undefined);
    await ctx.systemDb.mediaAsset.delete({ where: { id: row.id } });
    media++;
  }

  let notifications = 0;
  const table = await ctx.systemDb.$queryRaw<Array<{ table_name: string | null }>>
    `SELECT to_regclass('public.notification_log')::text AS table_name`;
  if (table[0]?.table_name) {
    notifications = await ctx.systemDb.$executeRawUnsafe(
      'DELETE FROM notification_log WHERE created_at < $1',
      new Date(now.getTime() - 90 * 24 * 60 * 60_000),
    );
  }

  ctx.logger.info(
    {
      deliveries: events.deliveries,
      events: events.events,
      outbox,
      notifications,
      media,
    },
    'maintenance completed',
  );
}

