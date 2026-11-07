import type { MembershipRole, User, UserStatus } from '../generated/prisma/client.js';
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

  async startMfaSetup(id: string, mfaSecretEnc: string): Promise<boolean> {
    const result = await this.db.user.updateMany({
      where: { id, mfaEnabled: false },
      data: { mfaSecretEnc, mfaEnabled: false, mfaLastUsedStep: null },
    });
    return result.count === 1;
  }

  async enableMfaWithStep(id: string, mfaSecretEnc: string, step: bigint): Promise<boolean> {
    const result = await this.db.user.updateMany({
      where: {
        id,
        mfaEnabled: false,
        mfaSecretEnc,
        OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: step } }],
      },
      data: { mfaEnabled: true, mfaLastUsedStep: step },
    });
    return result.count === 1;
  }

  async consumeMfaStep(id: string, step: bigint): Promise<boolean> {
    const result = await this.db.user.updateMany({
      where: {
        id,
        mfaEnabled: true,
        OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: step } }],
      },
      data: { mfaLastUsedStep: step },
    });
    return result.count === 1;
  }

  async disableMfa(id: string): Promise<boolean> {
    const result = await this.db.user.updateMany({
      where: { id, mfaEnabled: true },
      data: { mfaEnabled: false, mfaSecretEnc: null, mfaLastUsedStep: null },
    });
    return result.count === 1;
  }

  async hasActivePrivilegedMembership(id: string): Promise<boolean> {
    const count = await this.db.membership.count({
      where: {
        userId: id,
        acceptedAt: { not: null },
        disabledAt: null,
        role: { in: ['owner', 'admin'] },
      },
    });
    return count > 0;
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
