import { Prisma } from '../generated/prisma/client.js';
import type {
  DomainEventDelivery,
  EventConsumer,
  JobOutbox,
  Publication,
} from '../generated/prisma/client.js';
import type { SystemDb } from '../repositories/base.js';
import type { TenantDb } from '../repositories/base.js';

// Nơi duy nhất (cùng ping.ts) được raw query. Tham số chỉ là number/Date/enum đã kiểm tra — không chuỗi người dùng.

/** Advisory transaction lock for a tenant-scoped source/target/day rate key. Parameterized and transaction-local. */
export async function lockCrossPromoRateKey(db: TenantDb, key: string): Promise<void> {
  await db.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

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

/**
 * Claim scheduled publications atomically. Must execute within the caller's
 * system transaction; caller must enqueue publish outbox records in that same tx.
 */
export function claimDuePublications(
  db: SystemDb,
  organizationId: string,
  limit: number,
  now: Date = new Date(),
): Promise<Publication[]> {
  const n = assertLimit(limit);
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new RangeError('invalid now');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organizationId)) {
    throw new RangeError('invalid organizationId');
  }
  return db
    .$queryRaw<PublicationRow[]>(
      Prisma.sql`
    WITH claimed AS (
      UPDATE "publications" p
      SET "status" = 'queued'::"publication_status", "updated_at" = now()
      WHERE p."id" IN (
        SELECT "id" FROM "publications"
        WHERE "organization_id" = ${organizationId}::uuid
          AND "status" = 'scheduled'::"publication_status"
          AND "paused_at" IS NULL AND "scheduled_at" <= ${now}
        ORDER BY "scheduled_at" ASC, "id" ASC
        LIMIT ${n}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING p.*
    ),
    enqueued AS (
      INSERT INTO "job_outbox" (
        "id", "organization_id", "kind", "aggregate_id", "generation",
        "payload", "available_at", "created_at"
      )
      SELECT
        md5(c."id"::text || ':publish:' || c."generation"::text)::uuid,
        c."organization_id",
        'publish'::"outbox_kind",
        c."id"::text,
        c."generation",
        '{}'::jsonb,
        now(),
        now()
      FROM claimed c
      ON CONFLICT ("kind", "aggregate_id", "generation") DO NOTHING
      RETURNING "aggregate_id"
    )
    SELECT c.*
    FROM claimed c
    LEFT JOIN enqueued e ON e."aggregate_id" = c."id"::text
    ORDER BY c."scheduled_at" ASC, c."id" ASC
  `,
    )
    .then((rows) => rows.map(mapPublication));
}

type PublicationRow = {
  id: string;
  organization_id: string;
  campaign_id: string | null;
  campaign_generation_id: string | null;
  content_item_id: string;
  content_version_id: string;
  content_variant_id: string | null;
  approval_id: string;
  facebook_page_id: string;
  scheduled_at: Date;
  status: Publication['status'];
  generation: number;
  rendered_payload: Publication['renderedPayload'];
  fingerprint: string;
  attempts_count: number;
  next_retry_at: Date | null;
  provider_post_id: string | null;
  provider_permalink: string | null;
  published_at: Date | null;
  last_error_class: string | null;
  last_error_message: string | null;
  needs_review_reason: string | null;
  created_by: string;
  paused_at: Date | null;
  cancelled_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

function mapPublication(r: PublicationRow): Publication {
  return {
    id: r.id,
    organizationId: r.organization_id,
    campaignId: r.campaign_id,
    campaignGenerationId: r.campaign_generation_id,
    contentItemId: r.content_item_id,
    contentVersionId: r.content_version_id,
    contentVariantId: r.content_variant_id,
    approvalId: r.approval_id,
    facebookPageId: r.facebook_page_id,
    scheduledAt: r.scheduled_at,
    status: r.status,
    generation: r.generation,
    renderedPayload: r.rendered_payload,
    fingerprint: r.fingerprint,
    attemptsCount: r.attempts_count,
    nextRetryAt: r.next_retry_at,
    providerPostId: r.provider_post_id,
    providerPermalink: r.provider_permalink,
    publishedAt: r.published_at,
    lastErrorClass: r.last_error_class,
    lastErrorMessage: r.last_error_message,
    needsReviewReason: r.needs_review_reason,
    createdBy: r.created_by,
    pausedAt: r.paused_at,
    cancelledAt: r.cancelled_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
