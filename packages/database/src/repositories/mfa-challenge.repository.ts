import type { MfaChallenge } from '../generated/prisma/client.js';
import { SystemRepository } from './base.js';

export interface CreateMfaChallengeInput {
  userId: string;
  organizationId: string;
  tokenHash: string;
  ip?: string | null;
  userAgent?: string | null;
  expiresAt: Date;
}

export class MfaChallengeSystemRepository extends SystemRepository {
  create(input: CreateMfaChallengeInput): Promise<MfaChallenge> {
    return this.db.mfaChallenge.create({
      data: { ...input, ip: input.ip ?? null, userAgent: input.userAgent ?? null },
    });
  }

  findByTokenHash(tokenHash: string): Promise<MfaChallenge | null> {
    return this.db.mfaChallenge.findUnique({ where: { tokenHash } });
  }

  async consume(id: string, now: Date = new Date()): Promise<boolean> {
    const result = await this.db.mfaChallenge.updateMany({
      where: { id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    return result.count === 1;
  }

  deleteExpiredBefore(cutoff: Date): Promise<number> {
    return this.db.mfaChallenge.deleteMany({ where: { expiresAt: { lt: cutoff } } }).then((r) => r.count);
  }
}
