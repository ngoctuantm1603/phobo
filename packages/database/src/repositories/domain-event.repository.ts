import type { DomainEvent, DomainEventDelivery, EventConsumer, Prisma } from '../generated/prisma/client.js';
import { createHash } from 'node:crypto';
import { SystemRepository, TenantRepository, assertTenantRows } from './base.js';
import { claimDeliveries } from '../tooling/claim.js';
import { withAppendOnlyBypass } from '../tooling/append-only-bypass.js';

/** Worker đã mất lease (delivery được claim lại với attempts mới) — không được ghi kết quả. */
export class StaleDeliveryClaimError extends Error {
  readonly code = 'STALE_DELIVERY_CLAIM';
  constructor(
    readonly eventId: string,
    readonly consumer: EventConsumer,
    readonly expectedAttempt: number,
  ) {
    super(`Stale delivery claim: ${consumer} event=${eventId} attempt=${expectedAttempt}`);
    this.name = 'StaleDeliveryClaimError';
  }
}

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
  async appendIdempotentForOrganization(
    organizationId: string,
    input: AppendEventInput,
    consumers: readonly EventConsumer[],
  ): Promise<DomainEvent> {
    const eventId = deterministicEventId(organizationId, input);
    const existing = await this.db.domainEvent.findUnique({ where: { id: eventId } });
    if (existing) return existing;
    const event = await this.db.domainEvent.create({
      data: {
        id: eventId,
        organizationId,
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
          organizationId,
          consumer,
        })),
        skipDuplicates: true,
      });
    }
    // Concurrent replicas derive the same event UUID. The DB primary key is the durable idempotency fence;
    // a losing transaction may fail here and will safely retry on the next monitor tick.
    return event;
  }

  async appendForOrganization(
    organizationId: string,
    input: AppendEventInput,
    consumers: readonly EventConsumer[],
  ): Promise<DomainEvent> {
    const event = await this.db.domainEvent.create({
      data: {
        organizationId,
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
          organizationId,
          consumer,
        })),
        skipDuplicates: true,
      });
    }
    return event;
  }

  countByStatus(status: 'pending' | 'failed'): Promise<number> {
    return this.db.domainEventDelivery.count({ where: { status } });
  }

  claimDeliveries(consumer: EventConsumer, limit = 50, leaseMs = 5 * 60_000): Promise<DomainEventDelivery[]> {
    return claimDeliveries(this.db, consumer, limit, leaseMs);
  }

  /**
   * Ghi kết quả xử lý với fencing token = `attempts` trả về lúc claim (DB-01-REVIEW MUST-1):
   * chỉ update khi `attempts = expectedAttempt` và `status = pending`; worker đã mất lease (bị claim lại,
   * attempts đã tăng) → `StaleDeliveryClaimError`, không được commit kết quả.
   * `status='retry'`: giữ pending, đặt `nextAttemptAt = retryAt` (policy backoff do consumer/OUTBOX-01 quyết)
   * và **tăng `attempts`** để token của worker vừa trả về trở thành stale; claim lại sau `retryAt` mới nhận token mới.
   */
  async markDelivery(
    eventId: string,
    consumer: EventConsumer,
    expectedAttempt: number,
    status: 'done' | 'failed' | 'retry',
    opts: { error?: string; retryAt?: Date; now?: Date } = {},
  ): Promise<void> {
    const now = opts.now ?? new Date();
    const lastError = opts.error ? opts.error.slice(0, 2000) : null;
    const data =
      status === 'retry'
        ? {
            status: 'pending' as const,
            lastError,
            nextAttemptAt: opts.retryAt ?? now,
            attempts: { increment: 1 },
          }
        : status === 'done'
          ? { status: 'done' as const, lastError, processedAt: now }
          : { status: 'failed' as const, lastError };
    const r = await this.db.domainEventDelivery.updateMany({
      where: { eventId, consumer, attempts: expectedAttempt, status: 'pending' },
      data,
    });
    if (r.count !== 1) throw new StaleDeliveryClaimError(eventId, consumer, expectedAttempt);
  }

  findEvent(id: string): Promise<DomainEvent | null> {
    return this.db.domainEvent.findUnique({ where: { id } });
  }

  async cleanupRetention(now = new Date()): Promise<{ deliveries: number; events: number }> {
    const doneBefore = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
    const eventsBefore = new Date(now.getTime() - 90 * 24 * 60 * 60_000);
    return withAppendOnlyBypass(this.ctx, async (tx) => {
      const deliveries = await tx.domainEventDelivery.deleteMany({
        where: { status: 'done', processedAt: { lt: doneBefore } },
      });
      const events = await tx.domainEvent.deleteMany({
        where: {
          occurredAt: { lt: eventsBefore },
          deliveries: { none: { status: 'pending' } },
        },
      });
      return { deliveries: deliveries.count, events: events.count };
    });
  }
}

function deterministicEventId(organizationId: string, input: AppendEventInput): string {
  const hash = createHash('sha256')
    .update(`${organizationId}\0${input.type}\0${input.aggregateType}\0${input.aggregateId}`)
    .digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
