import type { NotificationChannel, NotificationKind, Prisma } from '@prisma/client';
import { SystemRepository, TenantRepository, assertTenantRow } from './base.js';

export interface UpsertNotificationChannelInput {
  id?: string;
  kind: NotificationKind;
  configEnc: string;
  chatIdMasked?: string | null;
  events: string[];
  enabled: boolean;
}

export class NotificationChannelRepository extends TenantRepository {
  async get(kind: NotificationKind = 'telegram'): Promise<NotificationChannel | null> {
    const row = await this.db.notificationChannel.findFirst({ where: { kind } });
    return row ? assertTenantRow(row, this.ctx, 'NotificationChannel') : null;
  }

  async upsert(input: UpsertNotificationChannelInput): Promise<NotificationChannel> {
    const data = {
      ...(input.id ? { id: input.id } : {}),
      organizationId: this.organizationId,
      kind: input.kind,
      configEnc: input.configEnc,
      chatIdMasked: input.chatIdMasked ?? null,
      events: input.events,
      enabled: input.enabled,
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
}
