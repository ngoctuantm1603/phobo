import type { IdempotencyKey, Prisma } from '../generated/prisma/client.js';
import { TenantRepository, assertTenantRow } from './base.js';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface ReserveIdempotencyKeyInput {
  scope: string;
  key: string;
  requestHash: string;
  now?: Date;
  expiresAt?: Date;
}

export interface ReserveIdempotencyKeyResult {
  record: IdempotencyKey;
  created: boolean;
}

export interface CompleteIdempotencyKeyInput {
  scope: string;
  key: string;
  requestHash: string;
  responseStatus: number;
  responseBody?: Prisma.InputJsonValue;
  resourceId?: string | null;
  now?: Date;
}

function assertToken(name: string, value: string, max: number): string {
  if (!value || value.length > max) throw new RangeError(`${name} must be 1..${max} characters`);
  return value;
}

function assertHash(value: string): string {
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new RangeError('requestHash must be a SHA-256 hex digest');
  return value.toLowerCase();
}

/**
 * Durable 24h Idempotency-Key storage. The caller hashes the canonical request
 * body and treats an active row with a different requestHash as a conflict.
 */
export class IdempotencyKeyRepository extends TenantRepository {
  async findActive(scope: string, key: string, now = new Date()): Promise<IdempotencyKey | null> {
    const row = await this.db.idempotencyKey.findFirst({
      where: {
        scope: assertToken('scope', scope, 100),
        key: assertToken('key', key, 255),
        expiresAt: { gt: now },
      },
    });
    return row ? assertTenantRow(row, this.ctx, 'IdempotencyKey') : null;
  }

  async reserve(input: ReserveIdempotencyKeyInput): Promise<ReserveIdempotencyKeyResult> {
    const now = input.now ?? new Date();
    const scope = assertToken('scope', input.scope, 100);
    const key = assertToken('key', input.key, 255);
    const requestHash = assertHash(input.requestHash);
    const expiresAt = input.expiresAt ?? new Date(now.getTime() + IDEMPOTENCY_TTL_MS);
    if (!(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime()) || expiresAt <= now) {
      throw new RangeError('expiresAt must be after now');
    }

    // Expired keys may be reused. deleteMany + createMany(skipDuplicates) is
    // race-safe under the unique (organization_id, scope, key) constraint.
    await this.db.idempotencyKey.deleteMany({ where: { scope, key, expiresAt: { lte: now } } });
    const created = await this.db.idempotencyKey.createMany({
      data: [
        {
          organizationId: this.organizationId,
          scope,
          key,
          requestHash,
          expiresAt,
        },
      ],
      skipDuplicates: true,
    });
    const record = await this.db.idempotencyKey.findFirstOrThrow({ where: { scope, key } });
    return {
      record: assertTenantRow(record, this.ctx, 'IdempotencyKey'),
      created: created.count === 1,
    };
  }

  async complete(input: CompleteIdempotencyKeyInput): Promise<IdempotencyKey | null> {
    const now = input.now ?? new Date();
    const scope = assertToken('scope', input.scope, 100);
    const key = assertToken('key', input.key, 255);
    const requestHash = assertHash(input.requestHash);
    if (!Number.isInteger(input.responseStatus) || input.responseStatus < 100 || input.responseStatus > 599) {
      throw new RangeError('responseStatus must be an HTTP status');
    }

    const result = await this.db.idempotencyKey.updateMany({
      where: { scope, key, requestHash, expiresAt: { gt: now } },
      data: {
        responseStatus: input.responseStatus,
        ...(input.responseBody !== undefined ? { responseBody: input.responseBody } : {}),
        resourceId: input.resourceId ?? null,
        completedAt: now,
      },
    });
    if (result.count !== 1) return null;
    return this.findActive(scope, key, now);
  }

  purgeExpired(before = new Date()): Promise<number> {
    return this.db.idempotencyKey.deleteMany({ where: { expiresAt: { lte: before } } }).then((r) => r.count);
  }
}
