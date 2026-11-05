import type { NotificationLog } from '@prisma/client';
import {
  SystemRepository,
  TenantRepository,
  assertTenantRows,
  clampLimit,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';

export class NotificationLogRepository extends TenantRepository {
  async list(query: CursorQuery = {}): Promise<Page<NotificationLog>> {
    const limit = clampLimit(query.limit);
    const rows = await this.db.notificationLog.findMany({
      where: query.cursor ? { id: { lt: query.cursor } } : {},
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'NotificationLog'), limit);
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
