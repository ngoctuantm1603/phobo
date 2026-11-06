import type { NotificationChannel, NotificationKind, Prisma } from '@prisma/client';
import { SystemRepository, TenantRepository, assertTenantRow } from './base.js';

export interface UpsertNotificationChannelInput {
  id?: string;
  kind: NotificationKind;
  configEnc: string;
  chatIdMasked?: string | null;
  events: string[];
  enabled: boolean;
  dailyReportHour?: number | null;
}

export class NotificationChannelRepository extends TenantRepository {
  async get(kind: NotificationKind = 'telegram'): Promise<NotificationChannel | null> {
    const row = await this.db.notificationChannel.findFirst({ where: { kind } });
    return row ? assertTenantRow(row, this.ctx, 'NotificationChannel') : null;
  }

  async upsert(input: UpsertNotificationChannelInput): Promise<NotificationChannel> {
    if (
      input.dailyReportHour != null &&
      (!Number.isInteger(input.dailyReportHour) || input.dailyReportHour < 0 || input.dailyReportHour > 23)
    ) {
      throw new RangeError('dailyReportHour must be an integer between 0 and 23');
    }
    const data = {
      ...(input.id ? { id: input.id } : {}),
      organizationId: this.organizationId,
      kind: input.kind,
      configEnc: input.configEnc,
      chatIdMasked: input.chatIdMasked ?? null,
      events: input.events,
      enabled: input.enabled,
      dailyReportHour: input.dailyReportHour ?? null,
    } satisfies Prisma.NotificationChannelUncheckedCreateInput;
    const existing = await this.get(input.kind);
    const row = existing
      ? await this.db.notificationChannel.update({
          where: { id: existing.id },
          data: {
            configEnc: input.configEnc,
            chatIdMasked: input.chatIdMasked ?? existing.chatIdMasked,
            events: input.events,
            enabled: input.enabled,
            ...(input.dailyReportHour !== undefined ? { dailyReportHour: input.dailyReportHour } : {}),
          },
        })
      : await this.db.notificationChannel.create({ data });
    return assertTenantRow(row, this.ctx, 'NotificationChannel');
  }

  async setEnabled(id: string, enabled: boolean): Promise<NotificationChannel | null> {
    const result = await this.db.notificationChannel.updateMany({ where: { id }, data: { enabled } });
    return result.count === 1
      ? this.db.notificationChannel
          .findFirst({ where: { id } })
          .then((row) => (row ? assertTenantRow(row, this.ctx, 'NotificationChannel') : null))
      : null;
  }
}

export class NotificationChannelSystemRepository extends SystemRepository {
  findEnabledForOrg(organizationId: string): Promise<NotificationChannel[]> {
    return this.db.notificationChannel.findMany({ where: { organizationId, enabled: true } });
  }

  /** Scheduler filters the current local hour using each organization's configured timezone. */
  findDailyReportCandidates(): Promise<Array<NotificationChannel & { organization: { timezone: string } }>> {
    return this.db.notificationChannel.findMany({
      where: { enabled: true, dailyReportHour: { not: null } },
      include: { organization: { select: { timezone: true } } },
    });
  }

  /** Execute inside the SAME transaction as append(digest.daily), using the transaction-backed repository. */
  async claimDailyReport(channelId: string, organizationId: string, localDate: string): Promise<boolean> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate) || !Number.isFinite(Date.parse(localDate))) {
      throw new RangeError('localDate must be YYYY-MM-DD');
    }
    const rows = await this.db.$queryRaw<Array<{ id: string }>>`
      UPDATE notification_channels
      SET daily_report_last_sent_date = CAST(${localDate} AS date), updated_at = NOW()
      WHERE id = CAST(${channelId} AS uuid)
        AND organization_id = CAST(${organizationId} AS uuid)
        AND enabled = TRUE AND daily_report_hour IS NOT NULL
        AND daily_report_last_sent_date IS DISTINCT FROM CAST(${localDate} AS date)
      RETURNING id`;
    return rows.length === 1;
  }
}
