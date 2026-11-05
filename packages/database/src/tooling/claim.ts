import { Prisma } from '@prisma/client';
import type { DomainEventDelivery, EventConsumer, JobOutbox } from '@prisma/client';
import type { SystemDb } from '../repositories/base.js';

// Nơi duy nhất (cùng ping.ts) được raw query. Tham số chỉ là number/Date/enum đã kiểm tra — không chuỗi người dùng.

function assertLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit phải trong 1..1000');
  return limit;
}

/** Claim atomically: UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING. Không có outbox vỡ giữa dispatcher. */
export function claimOutboxBatch(db: SystemDb, limit: number): Promise<JobOutbox[]> {
  const n = assertLimit(limit);
  // Dùng now() của Postgres (không phải Date của JS) để so sánh cùng độ phân giải/đồng hồ với default now() lúc insert.
  return db
    .$queryRaw<JobOutboxRow[]>(
      Prisma.sql`
    UPDATE "job_outbox" SET "dispatched_at" = now(), "attempts" = "attempts" + 1
    WHERE "id" IN (
      SELECT "id" FROM "job_outbox"
      WHERE "dispatched_at" IS NULL AND "available_at" <= now()
      ORDER BY "available_at" ASC
      LIMIT ${n}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "organization_id", "kind", "aggregate_id", "generation", "payload",
              "available_at", "dispatched_at", "attempts", "last_error", "created_at"
  `,
    )
    .then((rows) => rows.map(mapOutbox));
}

/** Claim deliveries của một consumer với lease: next_attempt_at đẩy tới now + lease, attempts + 1. */
export function claimDeliveries(
  db: SystemDb,
  consumer: EventConsumer,
  limit: number,
  leaseMs: number,
): Promise<DomainEventDelivery[]> {
  const n = assertLimit(limit);
  const leaseSec = Math.max(1, Math.ceil(leaseMs / 1000));
  return db
    .$queryRaw<DeliveryRow[]>(
      Prisma.sql`
    UPDATE "domain_event_deliveries" d
      SET "next_attempt_at" = now() + make_interval(secs => ${leaseSec}), "attempts" = d."attempts" + 1
    WHERE ("event_id", "consumer") IN (
      SELECT "event_id", "consumer" FROM "domain_event_deliveries"
      WHERE "consumer" = ${consumer}::"event_consumer" AND "status" = 'pending'::"delivery_status"
        AND "next_attempt_at" <= now()
      ORDER BY "next_attempt_at" ASC
      LIMIT ${n}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING d."event_id", d."organization_id", d."consumer", d."status", d."attempts", d."last_error",
              d."next_attempt_at", d."processed_at"
  `,
    )
    .then((rows) => rows.map(mapDelivery));
}

interface JobOutboxRow {
  id: string;
  organization_id: string;
  kind: JobOutbox['kind'];
  aggregate_id: string;
  generation: number;
  payload: JobOutbox['payload'];
  available_at: Date;
  dispatched_at: Date | null;
  attempts: number;
  last_error: string | null;
  created_at: Date;
}

interface DeliveryRow {
  event_id: string;
  organization_id: string;
  consumer: EventConsumer;
  status: DomainEventDelivery['status'];
  attempts: number;
  last_error: string | null;
  next_attempt_at: Date;
  processed_at: Date | null;
}

function mapOutbox(r: JobOutboxRow): JobOutbox {
  return {
    id: r.id,
    organizationId: r.organization_id,
    kind: r.kind,
    aggregateId: r.aggregate_id,
    generation: r.generation,
    payload: r.payload,
    availableAt: r.available_at,
    dispatchedAt: r.dispatched_at,
    attempts: r.attempts,
    lastError: r.last_error,
    createdAt: r.created_at,
  };
}

function mapDelivery(r: DeliveryRow): DomainEventDelivery {
  return {
    eventId: r.event_id,
    organizationId: r.organization_id,
    consumer: r.consumer,
    status: r.status,
    attempts: r.attempts,
    lastError: r.last_error,
    nextAttemptAt: r.next_attempt_at,
    processedAt: r.processed_at,
  };
}
