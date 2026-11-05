import type { JobOutbox, OutboxKind, Prisma } from '@prisma/client';
import { SystemRepository, TenantRepository } from './base.js';
import { claimOutboxBatch } from '../tooling/claim.js';

export interface EnqueueInput {
  kind: OutboxKind;
  aggregateId: string;
  generation?: number;
  payload?: Prisma.InputJsonValue;
  availableAt?: Date;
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
  claimBatch(limit = 50, now: Date = new Date()): Promise<JobOutbox[]> {
    return claimOutboxBatch(this.db, limit, now);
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
}
