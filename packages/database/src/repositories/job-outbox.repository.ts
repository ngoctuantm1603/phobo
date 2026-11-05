import type { JobOutbox, OutboxKind, Prisma } from '@prisma/client';
import { SystemRepository, TenantRepository } from './base.js';
import { claimOutboxBatch } from '../tooling/claim.js';
import type { OrphanMediaRow } from './media-asset.repository.js';

export interface EnqueueInput {
  kind: OutboxKind;
  aggregateId: string;
  generation?: number;
  payload?: Prisma.InputJsonValue;
  availableAt?: Date;
}

export interface AdminOutboxRow {
  kind: OutboxKind;
  aggregateId: string;
  generation: number;
  attempts: number;
  availableAt: Date;
  lastError: string | null;
}

/** Tenant: ghi outbox cùng transaction với thay đổi nghiệp vụ (ARCHITECTURE-v0.2 §5). */
export class JobOutboxRepository extends TenantRepository {
  /**
   * Idempotent theo unique (kind, aggregate_id, generation): trùng → trả dòng cũ, không ném.
   * Dùng createMany skipDuplicates rồi đọc lại để tránh race.
   */
  async enqueue(input: EnqueueInput): Promise<JobOutbox> {
    const generation = input.generation ?? 1;
    await this.db.jobOutbox.createMany({
      data: [
        {
          organizationId: this.organizationId,
          kind: input.kind,
          aggregateId: input.aggregateId,
          generation,
          payload: input.payload ?? {},
          availableAt: input.availableAt ?? new Date(),
        },
      ],
      skipDuplicates: true,
    });
    return this.db.jobOutbox.findFirstOrThrow({
      where: { kind: input.kind, aggregateId: input.aggregateId, generation },
    });
  }

  listPending(limit = 100): Promise<JobOutbox[]> {
    return this.db.jobOutbox.findMany({
      where: { dispatchedAt: null },
      orderBy: { availableAt: 'asc' },
      take: limit,
    });
  }
}

/** System (dispatcher): claim batch an toàn giữa nhiều dispatcher (FOR UPDATE SKIP LOCKED trong tooling). */
export class JobOutboxSystemRepository extends SystemRepository {
  countPending(now: Date = new Date()): Promise<number> {
    return this.db.jobOutbox.count({ where: { dispatchedAt: null, availableAt: { lte: now } } });
  }

  async oldestPending(now: Date = new Date()): Promise<Date | null> {
    const row = await this.db.jobOutbox.findFirst({
      where: { dispatchedAt: null, availableAt: { lte: now } },
      orderBy: { availableAt: 'asc' },
      select: { availableAt: true },
    });
    return row?.availableAt ?? null;
  }

  countClaimedStale(staleMs = 5 * 60_000, now: Date = new Date()): Promise<number> {
    const before = new Date(now.getTime() - staleMs);
    return this.db.jobOutbox.count({ where: { dispatchedAt: { not: null, lt: before } } });
  }

  listForAdmin(
    status: 'pending' | 'stale',
    limit = 50,
    now: Date = new Date(),
    staleMs = 5 * 60_000,
  ): Promise<AdminOutboxRow[]> {
    const take = Math.min(Math.max(Math.trunc(limit), 1), 200);
    const where =
      status === 'pending'
        ? { dispatchedAt: null, availableAt: { lte: now } }
        : { dispatchedAt: { not: null, lt: new Date(now.getTime() - staleMs) } };
    return this.db.jobOutbox.findMany({
      where,
      orderBy: status === 'pending' ? { availableAt: 'asc' } : { dispatchedAt: 'asc' },
      take,
      select: {
        kind: true,
        aggregateId: true,
        generation: true,
        attempts: true,
        availableAt: true,
        lastError: true,
      },
    });
  }

  claimBatch(limit = 50): Promise<JobOutbox[]> {
    return claimOutboxBatch(this.db, limit);
  }

  /** Watchdog: dòng đã claim quá `staleMs` mà chưa xác nhận → thả lại để claim tiếp. */
  releaseStale(staleMs: number, now: Date = new Date()): Promise<number> {
    const before = new Date(now.getTime() - staleMs);
    return this.db.jobOutbox
      .updateMany({ where: { dispatchedAt: { not: null, lt: before } }, data: { dispatchedAt: null } })
      .then((r) => r.count);
  }

  markFailed(id: string, error: string): Promise<JobOutbox> {
    return this.db.jobOutbox.update({
      where: { id },
      data: { dispatchedAt: null, lastError: error.slice(0, 2000) },
    });
  }

  /** Xác nhận đã vào queue thành công: xóa dòng (outbox không phải lịch sử; audit/log ở nơi khác). */
  ack(ids: string[]): Promise<number> {
    if (ids.length === 0) return Promise.resolve(0);
    return this.db.jobOutbox.deleteMany({ where: { id: { in: ids } } }).then((r) => r.count);
  }

  deleteClaimedOlderThan(before: Date): Promise<number> {
    return this.db.jobOutbox
      .deleteMany({ where: { dispatchedAt: { not: null, lt: before } } })
      .then((result) => result.count);
  }

  listOrphanMedia(before: Date, limit = 500): Promise<OrphanMediaRow[]> {
    return this.db.mediaAsset.findMany({
      where: {
        deletedAt: { lt: before },
        contentVersionMedia: { none: {} },
        contentVariantMedia: { none: {} },
      },
      orderBy: { deletedAt: 'asc' },
      take: Math.min(Math.max(Math.trunc(limit), 1), 1000),
      select: { id: true, storageKey: true, thumbnailKey: true },
    });
  }

  deleteOrphanMedia(id: string, before: Date): Promise<number> {
    return this.db.mediaAsset
      .deleteMany({
        where: {
          id,
          deletedAt: { lt: before },
          contentVersionMedia: { none: {} },
          contentVariantMedia: { none: {} },
        },
      })
      .then((result) => result.count);
  }
}
