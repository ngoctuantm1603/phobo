import type { NotificationLog } from '../generated/prisma/client.js';
import {
  SystemRepository,
  TenantRepository,
  assertTenantRows,
  clampLimit,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';

export interface NotificationLogQuery extends CursorQuery {
  eventType?: string;
  status?: 'sent' | 'error' | 'pending';
}

export type NotificationLogWithEventType = NotificationLog & { eventType: string };

export class NotificationLogRepository extends TenantRepository {
  async list(query: NotificationLogQuery = {}): Promise<Page<NotificationLogWithEventType>> {
    const limit = clampLimit(query.limit);
    const rows = await this.db.notificationLog.findMany({
      where: {
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
        ...(query.eventType ? { event: { type: query.eventType } } : {}),
        ...(query.status === 'sent' ? { sentAt: { not: null } } : {}),
        ...(query.status === 'error' ? { error: { not: null }, sentAt: null } : {}),
        ...(query.status === 'pending' ? { error: null, sentAt: null } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { event: { select: { type: true } } },
    });
    const safeRows = assertTenantRows(rows, this.ctx, 'NotificationLog');
    return toPage(
      safeRows.map(({ event, ...row }) => ({ ...row, eventType: event.type })),
      limit,
    );
  }

  findErrorForRetry(id: string): Promise<NotificationLog | null> {
    return this.db.notificationLog.findFirst({ where: { id, error: { not: null }, sentAt: null } });
  }

  /** Re-queues only a previously failed notify delivery; concurrent retries have one winner. */
  async retryFailedDelivery(id: string, now = new Date()): Promise<NotificationLog | null> {
    const log = await this.findErrorForRetry(id);
    if (!log) return null;
    const changed = await this.db.domainEventDelivery.updateMany({
      where: { eventId: log.eventId, consumer: 'notify', status: 'failed' },
      data: { status: 'pending', attempts: 0, lastError: null, nextAttemptAt: now, processedAt: null },
    });
    return changed.count === 1 ? log : null;
  }
}

export class NotificationLogSystemRepository extends SystemRepository {
  async insertIfAbsent(input: {
    organizationId: string;
    channelId: string;
    eventId: string;
    dedupKey: string;
  }): Promise<boolean> {
    const result = await this.db.notificationLog.createMany({ data: [input], skipDuplicates: true });
    return result.count === 1;
  }

  async markSent(channelId: string, dedupKey: string, sentAt = new Date()): Promise<void> {
    await this.db.notificationLog.updateMany({
      where: { channelId, dedupKey },
      data: { sentAt, error: null },
    });
  }

  async markError(channelId: string, dedupKey: string, error: string): Promise<void> {
    await this.db.notificationLog.updateMany({
      where: { channelId, dedupKey },
      data: { error: error.slice(0, 2000) },
    });
  }

  findByDedup(channelId: string, dedupKey: string): Promise<NotificationLog | null> {
    return this.db.notificationLog.findUnique({
      where: { channelId_dedupKey: { channelId, dedupKey } },
    });
  }

  deleteOlderThan(before: Date): Promise<number> {
    return this.db.notificationLog.deleteMany({ where: { createdAt: { lt: before } } }).then((r) => r.count);
  }
}
