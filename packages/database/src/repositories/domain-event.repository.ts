import type { DeliveryStatus, DomainEvent, DomainEventDelivery, EventConsumer, Prisma } from '@prisma/client';
import { SystemRepository, TenantRepository, assertTenantRows } from './base.js';
import { claimDeliveries } from '../tooling/claim.js';

export interface AppendEventInput {
  type: string;
  aggregateType: string;
  aggregateId: string;
  /** Đã whitelist ở tầng service. */
  payload?: Prisma.InputJsonValue;
}

/** Tenant: ghi event + 1 delivery/consumer đang bật, cùng transaction (SCHEMA-v0.2 §5). */
export class DomainEventRepository extends TenantRepository {
  async append(input: AppendEventInput, consumers: readonly EventConsumer[]): Promise<DomainEvent> {
    const event = await this.db.domainEvent.create({
      data: {
        organizationId: this.organizationId,
        type: input.type,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        payload: input.payload ?? {},
      },
    });
    if (consumers.length > 0) {
      await this.db.domainEventDelivery.createMany({
        data: [...new Set(consumers)].map((consumer) => ({
          eventId: event.id,
          organizationId: this.organizationId,
          consumer,
        })),
        skipDuplicates: true,
      });
    }
    return event;
  }

  async listByAggregate(aggregateType: string, aggregateId: string, limit = 100): Promise<DomainEvent[]> {
    const rows = await this.db.domainEvent.findMany({
      where: { aggregateType, aggregateId },
      orderBy: { occurredAt: 'asc' },
      take: limit,
    });
    return assertTenantRows(rows, this.ctx, 'DomainEvent');
  }

  async listDeliveries(eventId: string): Promise<DomainEventDelivery[]> {
    const rows = await this.db.domainEventDelivery.findMany({ where: { eventId } });
    return assertTenantRows(rows, this.ctx, 'DomainEventDelivery');
  }
}

/** System (consumer processors): claim theo consumer với lease; mark done/failed. */
export class DomainEventSystemRepository extends SystemRepository {
  claimDeliveries(
    consumer: EventConsumer,
    limit = 50,
    leaseMs = 5 * 60_000,
    now: Date = new Date(),
  ): Promise<DomainEventDelivery[]> {
    return claimDeliveries(this.db, consumer, limit, leaseMs, now);
  }

  markDelivery(
    eventId: string,
    consumer: EventConsumer,
    status: DeliveryStatus,
    error?: string,
    now: Date = new Date(),
  ): Promise<DomainEventDelivery> {
    return this.db.domainEventDelivery.update({
      where: { eventId_consumer: { eventId, consumer } },
      data: {
        status,
        lastError: error ? error.slice(0, 2000) : null,
        ...(status === 'done' ? { processedAt: now } : {}),
      },
    });
  }

  findEvent(id: string): Promise<DomainEvent | null> {
    return this.db.domainEvent.findUnique({ where: { id } });
  }
}
