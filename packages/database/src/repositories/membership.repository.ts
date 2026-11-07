import type { Membership, MembershipRole } from '../generated/prisma/client.js';
import {
  assertTenantRow,
  assertTenantRows,
  clampLimit,
  TenantRepository,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';

export interface CreateMembershipInput {
  userId: string;
  role: MembershipRole;
  invitedBy?: string | null;
  acceptedAt?: Date | null;
}

export type MembershipWithUser = Membership & {
  user: { id: string; email: string; displayName: string; status: string };
};

export class MembershipRepository extends TenantRepository {
  private readonly model = 'Membership';

  async findByUser(userId: string): Promise<Membership | null> {
    const row = await this.db.membership.findFirst({ where: { userId } });
    return row ? assertTenantRow(row, this.ctx, this.model) : null;
  }

  async findById(id: string): Promise<Membership | null> {
    const row = await this.db.membership.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, this.model) : null;
  }

  async list(q: CursorQuery = {}): Promise<Page<MembershipWithUser>> {
    const limit = clampLimit(q.limit);
    const rows = await this.db.membership.findMany({
      where: q.cursor ? { id: { gt: q.cursor } } : {},
      orderBy: { id: 'asc' },
      take: limit + 1,
      include: { user: { select: { id: true, email: true, displayName: true, status: true } } },
    });
    return toPage(assertTenantRows(rows, this.ctx, this.model), limit);
  }

  countActiveByRole(role: MembershipRole): Promise<number> {
    return this.db.membership.count({ where: { role, disabledAt: null, acceptedAt: { not: null } } });
  }

  /** Caller truyền scalar userId; extension chặn nested `user: { connect }`. */
  create(input: CreateMembershipInput): Promise<Membership> {
    return this.db.membership.create({
      data: {
        organizationId: this.organizationId,
        userId: input.userId,
        role: input.role,
        invitedBy: input.invitedBy ?? null,
        acceptedAt: input.acceptedAt ?? null,
      },
    });
  }

  updateRole(id: string, role: MembershipRole): Promise<Membership> {
    return this.db.membership.update({ where: { id }, data: { role } });
  }

  disable(id: string, at: Date = new Date()): Promise<Membership> {
    return this.db.membership.update({ where: { id }, data: { disabledAt: at } });
  }

  enable(id: string): Promise<Membership> {
    return this.db.membership.update({ where: { id }, data: { disabledAt: null } });
  }
}
