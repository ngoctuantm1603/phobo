import { Inject, Injectable } from '@nestjs/common';
import {
  generateCsrfToken,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '@phobo/auth';
import {
  AuditLogRepository,
  AuditLogSystemRepository,
  SessionRepository,
  SessionSystemRepository,
  UserRepository,
  withSystemTx,
  withTenantTx,
} from '@phobo/database';
import { can, type Role } from '@phobo/permissions';
import { AppError, ErrorCodes, systemContext, type TenantContext } from '@phobo/shared';
import { getConfig } from '../config.js';
import { LoginRateLimitService } from './rate-limit.service.js';
import type { RequestActor } from './auth.types.js';

const DUMMY_HASH = hashPassword('phobo-dummy-password-never-used');

export interface RequestMeta {
  ip: string;
  userAgent: string | null;
  requestId?: string;
}

export interface LoginInput {
  email: string;
  password: string;
  organizationSlug?: string;
}

export interface AuthCookies {
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
}

@Injectable()
export class AuthService {
  constructor(@Inject(LoginRateLimitService) private readonly rateLimit: LoginRateLimitService) {}

  async login(input: LoginInput, meta: RequestMeta) {
    const email = input.email.trim().toLowerCase();
    if (await this.rateLimit.isBlocked(email, meta.ip)) throw rateLimited();

    const sys = systemContext('auth-login', meta.requestId);
    const users = new UserRepository(sys);
    const audit = new AuditLogSystemRepository(sys);
    const user = await users.findByEmail(email);
    const verification = await verifyPassword(input.password, user?.passwordHash ?? (await DUMMY_HASH));
    const memberships = user ? await users.listMembershipsForUser(user.id) : [];
    const active = memberships
      .filter((m) => m.acceptedAt && !m.disabledAt)
      .sort((a, b) => (a.acceptedAt?.getTime() ?? 0) - (b.acceptedAt?.getTime() ?? 0));
    const selected = input.organizationSlug
      ? active.find((m) => m.organization.slug === input.organizationSlug)
      : active[0];

    if (!user || user.status !== 'active' || !verification.valid || !selected) {
      await this.rateLimit.recordFailure(email, meta.ip);
      if (user && active[0]) {
        await audit
          .append(active[0].organizationId, {
            actorUserId: user.id,
            actorType: 'user',
            action: 'auth.login_failed',
            targetType: 'user',
            targetId: user.id,
            payload: { email_masked: maskEmail(email), ip: meta.ip },
            ip: meta.ip,
            userAgent: meta.userAgent,
          })
          .catch(() => undefined);
      }
      if (await this.rateLimit.isBlocked(email, meta.ip)) throw rateLimited();
      throw unauthenticated();
    }

    await this.rateLimit.clear(email, meta.ip);
    const rehashed = verification.needsRehash ? await hashPassword(input.password) : null;
    const cookies = await withSystemTx(sys, async (tx) => {
      const txUsers = new UserRepository(sys, tx);
      const txSessions = new SessionSystemRepository(sys, tx);
      const txAudit = new AuditLogSystemRepository(sys, tx);
      if (rehashed) await txUsers.updatePasswordHash(user.id, rehashed);
      await txUsers.touchLastLogin(user.id);
      const nextCookies = await this.createSession(txSessions, user.id, selected.organizationId, meta);
      await txAudit.append(selected.organizationId, {
        actorUserId: user.id,
        actorType: 'user',
        action: 'auth.login',
        targetType: 'session',
        payload: { userId: user.id, organizationId: selected.organizationId, ip: meta.ip },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return nextCookies;
    });

    return {
      cookies,
      body: {
        user: { id: user.id, email: user.email, displayName: user.displayName },
        organization: selected.organization,
        role: selected.role,
        csrfToken: cookies.csrfToken,
      },
    };
  }

  async me(ctx: TenantContext, actor: RequestActor) {
    const users = new UserRepository(systemContext('auth-me', ctx.requestId));
    const user = await users.findById(actor.userId);
    if (!user || user.status !== 'active') throw unauthenticated();
    const memberships = (await users.listMembershipsForUser(user.id)).filter(
      (m) => m.acceptedAt && !m.disabledAt,
    );
    const current = memberships.find((m) => m.organizationId === ctx.organizationId);
    if (!current) throw unauthenticated();
    return {
      user: { id: user.id, email: user.email, displayName: user.displayName },
      organization: current.organization,
      role: current.role,
      organizations: memberships.map((m) => ({ ...m.organization, role: m.role })),
    };
  }

  async listSessions(ctx: TenantContext, actor: RequestActor) {
    const repo = new SessionRepository(ctx);
    const rows = await repo.listActiveForUser(actor.userId);
    return rows.map((s) => ({
      id: s.id,
      ip: s.ip,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
    }));
  }

  async revokeSession(
    ctx: TenantContext,
    actor: RequestActor,
    targetSessionId: string,
    currentSessionId: string,
    meta: RequestMeta,
  ) {
    return withTenantTx(ctx, async (tx) => {
      const repo = new SessionRepository(ctx, tx);
      const own = await repo.listActiveForUser(actor.userId);
      const isOwn = own.some((s) => s.id === targetSessionId);
      if (!isOwn && !can({ role: actor.role as Role }, 'member.disable')) {
        throw new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền thu hồi phiên này', 403);
      }
      const count = await repo.revoke(targetSessionId);
      if (!count) throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy phiên', 404);
      await new AuditLogRepository(ctx, tx).append({
        actorUserId: actor.userId,
        actorType: 'user',
        action: 'auth.session.revoke',
        targetType: 'session',
        targetId: targetSessionId,
        payload: { self: targetSessionId === currentSessionId },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return { revoked: true, current: targetSessionId === currentSessionId };
    });
  }

  async logout(ctx: TenantContext, actor: RequestActor, sessionId: string, meta: RequestMeta) {
    const sys = systemContext('auth-logout', meta.requestId);
    await withSystemTx(sys, async (tx) => {
      await new SessionSystemRepository(sys, tx).revoke(sessionId);
      await new AuditLogSystemRepository(sys, tx).append(ctx.organizationId, {
        actorUserId: actor.userId,
        actorType: 'user',
        action: 'auth.logout',
        targetType: 'session',
        targetId: sessionId,
        payload: {},
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    });
  }

  async switchOrganization(
    ctx: TenantContext,
    actor: RequestActor,
    currentSessionId: string,
    organizationId: string,
    meta: RequestMeta,
  ) {
    const sys = systemContext('auth-switch-org', meta.requestId);
    const users = new UserRepository(sys);
    const memberships = await users.listMembershipsForUser(actor.userId);
    const target = memberships.find(
      (m) => m.organizationId === organizationId && m.acceptedAt !== null && m.disabledAt === null,
    );
    if (!target) throw new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền truy cập tổ chức này', 403);
    const cookies = await withSystemTx(sys, async (tx) => {
      const sessions = new SessionSystemRepository(sys, tx);
      await sessions.revoke(currentSessionId);
      const nextCookies = await this.createSession(sessions, actor.userId, target.organizationId, meta);
      await new AuditLogSystemRepository(sys, tx).append(ctx.organizationId, {
        actorUserId: actor.userId,
        actorType: 'user',
        action: 'auth.switch_org',
        targetType: 'organization',
        targetId: target.organizationId,
        payload: { fromOrganizationId: ctx.organizationId, toOrganizationId: target.organizationId },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return nextCookies;
    });
    return { cookies, organization: target.organization, role: target.role };
  }

  private async createSession(
    sessions: SessionSystemRepository,
    userId: string,
    organizationId: string,
    meta: RequestMeta,
  ): Promise<AuthCookies> {
    const cfg = getConfig();
    const sessionToken = generateSessionToken();
    const csrfToken = generateCsrfToken();
    const expiresAt = new Date(Date.now() + cfg.SESSION_TTL_HOURS * 60 * 60_000);
    await sessions.create({
      userId,
      organizationId,
      tokenHash: hashSessionToken(sessionToken),
      ip: meta.ip,
      userAgent: meta.userAgent,
      expiresAt,
    });
    return { sessionToken, csrfToken, expiresAt };
  }
}

function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

function unauthenticated(): AppError {
  return new AppError(ErrorCodes.UNAUTHENTICATED, 'Email hoặc mật khẩu không đúng', 401);
}

function rateLimited(): AppError {
  return new AppError(ErrorCodes.RATE_LIMITED, 'Thử đăng nhập quá nhiều lần. Vui lòng thử lại sau.', 429);
}
