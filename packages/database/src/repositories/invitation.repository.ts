import type { Invitation, MembershipRole } from '../generated/prisma/client.js';
import { SystemRepository, TenantRepository, assertTenantRows } from './base.js';

export interface CreateInvitationInput {
  email: string;
  role: MembershipRole;
  tokenHash: string;
  invitedBy?: string | null;
  expiresAt: Date;
}

export class InvitationRepository extends TenantRepository {
  create(input: CreateInvitationInput): Promise<Invitation> {
    return this.db.invitation.create({
      data: { ...input, organizationId: this.organizationId, invitedBy: input.invitedBy ?? null },
    });
  }

  /** Lời mời còn hiệu lực (chưa accept, chưa hết hạn). */
  async listPending(now: Date = new Date()): Promise<Invitation[]> {
    const rows = await this.db.invitation.findMany({
      where: { acceptedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    return assertTenantRows(rows, this.ctx, 'Invitation');
  }

  /** Revoke = cho hết hạn ngay (không xóa để còn truy vết). */
  revoke(id: string, now: Date = new Date()): Promise<number> {
    return this.db.invitation
      .updateMany({ where: { id, acceptedAt: null }, data: { expiresAt: now } })
      .then((r) => r.count);
  }
}

/** Người nhận lời mời chưa có session → tra cứu theo hash ở System. */
export class InvitationSystemRepository extends SystemRepository {
  findActiveByTokenHash(tokenHash: string, now: Date = new Date()): Promise<Invitation | null> {
    return this.db.invitation.findFirst({
      where: { tokenHash, acceptedAt: null, expiresAt: { gt: now } },
    });
  }

  markAccepted(id: string, now: Date = new Date()): Promise<number> {
    return this.db.invitation
      .updateMany({ where: { id, acceptedAt: null }, data: { acceptedAt: now } })
      .then((r) => r.count);
  }
}
