import {
  DomainEventRepository,
  FacebookPageRepository,
  MetaConnectionRepository,
  type TenantDb,
} from '@phobo/database';
import type { TenantContext } from '@phobo/shared';

export async function markConnectionNeedsReconnect(
  ctx: TenantContext,
  tx: TenantDb,
  connectionId: string,
  options: {
    pageId?: string;
    pageStatus?: 'limited' | 'disconnected';
    lastError?: string;
  } = {},
): Promise<{ eventEmitted: boolean }> {
  const connections = new MetaConnectionRepository(ctx, tx);
  const current = await connections.findById(connectionId);
  if (!current) return { eventEmitted: false };

  if (options.pageId && options.pageStatus) {
    const pages = new FacebookPageRepository(ctx, tx);
    const page = await pages.findById(options.pageId);
    if (!page || page.metaConnectionId !== connectionId) return { eventEmitted: false };
    await pages.update(options.pageId, {
      status: options.pageStatus,
      capabilityCheckedAt: new Date(),
    });
  }
  const changed = await connections.transitionStatus(connectionId, ['active', 'expired'], 'needs_reconnect', {
    lastCheckedAt: new Date(),
    lastError: options.lastError ?? current.lastError,
  });
  if (!changed) return { eventEmitted: false };

  await new DomainEventRepository(ctx, tx).append(
    {
      type: 'connection.needs_reconnect',
      aggregateType: 'meta_connection',
      aggregateId: connectionId,
      payload: {
        connectionId,
        ...(options.pageId ? { pageId: options.pageId } : {}),
      },
    },
    ['notify'],
  );
  return { eventEmitted: true };
}
