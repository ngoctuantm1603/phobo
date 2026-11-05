import type { MembershipRole, User, UserStatus } from '@prisma/client';
import { SystemRepository } from './base.js';

export interface CreateUserInput {
  email: string;
  passwordHash: string;
  displayName: string;
}

export interface UserMembershipSummary {
  membershipId: string;
  organizationId: string;
  role: MembershipRole;
  acceptedAt: Date | null;
  disabledAt: Date | null;
  organization: { id: string; slug: string; name: string };
}

/** `users` không có organization_id → System. Không bao giờ trả passwordHash ra ngoài tầng auth. */
export class UserRepository extends SystemRepository {
  findByEmail(email: string): Promise<User | null> {
    return this.db.user.findUnique({ where: { email } });
  }

  findById(id: string): Promise<User | null> {
    return this.db.user.findUnique({ where: { id } });
  }

  findByIds(ids: string[]): Promise<User[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.db.user.findMany({ where: { id: { in: [...new Set(ids)] } } });
  }

  create(input: CreateUserInput): Promise<User> {
    return this.db.user.create({ data: input });
  }

  updatePasswordHash(id: string, passwordHash: string): Promise<User> {
    return this.db.user.update({ where: { id }, data: { passwordHash } });
  }

  setStatus(id: string, status: UserStatus): Promise<User> {
    return this.db.user.update({ where: { id }, data: { status } });
  }

  touchLastLogin(id: string, at: Date = new Date()): Promise<User> {
    return this.db.user.update({ where: { id }, data: { lastLoginAt: at } });
  }

  /** Đọc chéo tenant có chủ đích (chọn org khi login / switch-org). Chỉ System. */
  async listMembershipsForUser(userId: string): Promise<UserMembershipSummary[]> {
    const rows = await this.db.membership.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      include: { organization: { select: { id: true, slug: true, name: true } } },
    });
    return rows.map((m) => ({
      membershipId: m.id,
      organizationId: m.organizationId,
      role: m.role,
      acceptedAt: m.acceptedAt,
      disabledAt: m.disabledAt,
      organization: m.organization,
    }));
  }
}
