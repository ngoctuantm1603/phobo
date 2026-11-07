import type { Session } from '../generated/prisma/client.js';
import type { TenantContext } from '@phobo/shared';
import { SystemRepository, TenantRepository, assertTenantRows } from './base.js';

export interface CreateSessionInput {
  userId: string;
  organizationId: string;
  tokenHash: string;
  expiresAt: Date;
  ip?: string | null;
  userAgent?: string | null;
  mfaVerifiedAt?: Date | null;
}

/** Session được tạo/tra cứu trước khi có tenant (login) → System. Không bao giờ nhận token thô, chỉ hash. */
export class SessionSystemRepository extends SystemRepository {
  create(input: CreateSessionInput): Promise<Session> {
    return this.db.session.create({ data: input });
  }

  /** Session còn hạn, chưa revoke. Kèm organizationId/userId để dựng TenantContext. */
  findActiveByTokenHash(tokenHash: string, now: Date = new Date()): Promise<Session | null> {
    return this.db.session.findFirst({
      where: { tokenHash, revokedAt: null, expiresAt: { gt: now } },
    });
  }

  touch(id: string, now: Date = new Date()): Promise<Session> {
    return this.db.session.update({ where: { id }, data: { lastSeenAt: now } });
  }

  revoke(id: string, now: Date = new Date()): Promise<number> {
    return this.db.session
      .updateMany({ where: { id, revokedAt: null }, data: { revokedAt: now } })
      .then((r) => r.count);
  }

  markMfaVerified(id: string, now: Date = new Date()): Promise<number> {
    return this.db.session
      .updateMany({ where: { id, revokedAt: null }, data: { mfaVerifiedAt: now } })
      .then((r) => r.count);
  }

  /** Mọi session của user ở mọi org (user bị disable / đổi mật khẩu). */
  revokeAllForUser(userId: string, exceptSessionId?: string, now: Date = new Date()): Promise<number> {
    return this.db.session
      .updateMany({
        where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
        data: { revokedAt: now },
      })
      .then((r) => r.count);
  }

  /** Session của user trong một org (membership bị disable). */
  revokeAllForMembership(organizationId: string, userId: string, now: Date = new Date()): Promise<number> {
    return this.db.session
      .updateMany({ where: { organizationId, userId, revokedAt: null }, data: { revokedAt: now } })
      .then((r) => r.count);
  }
}

/** Phía tenant: "session của tôi" / Admin thu hồi session user khác trong org. */
export class SessionRepository extends TenantRepository {
  constructor(ctx: TenantContext, db?: ConstructorParameters<typeof TenantRepository>[1]) {
    super(ctx, db);
  }

  async listActiveForUser(userId: string, now: Date = new Date()): Promise<Session[]> {
    const rows = await this.db.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      orderBy: { lastSeenAt: 'desc' },
    });
    return assertTenantRows(rows, this.ctx, 'Session');
  }

  revoke(id: string, now: Date = new Date()): Promise<number> {
    return this.db.session
      .updateMany({ where: { id, revokedAt: null }, data: { revokedAt: now } })
      .then((r) => r.count);
  }

  revokeAllForUser(userId: string, exceptSessionId?: string, now: Date = new Date()): Promise<number> {
    return this.db.session
      .updateMany({
        where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
        data: { revokedAt: now },
      })
      .then((r) => r.count);
  }
}
