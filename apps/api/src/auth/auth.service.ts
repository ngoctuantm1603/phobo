import { Inject, Injectable } from '@nestjs/common';
import { hashPassword, verifyPassword } from '@phobo/auth';
import {
  OrganizationRepository,
  SessionRepository,
  SessionSystemRepository,
  UserRepository,
  withSystemTx,
  withTenantTx,
} from '@phobo/database';
import { can, type Role } from '@phobo/permissions';
import {
  AppError,
  ErrorCodes,
  maskAuditEmail,
  systemContext,
  tenantContext,
  type TenantContext,
} from '@phobo/shared';
import pino from 'pino';
import { AuditService } from '../audit/audit.service.js';
import { LoginRateLimitService } from './rate-limit.service.js';
import { MfaService } from './mfa.service.js';
import { createAuthSession, type SessionRequestMeta } from './session-factory.js';
import type { RequestActor } from './auth.types.js';

export type { AuthCookies } from './session-factory.js';

const DUMMY_HASH = hashPassword('phobo-dummy-password-never-used');

export interface RequestMeta extends SessionRequestMeta {
  requestId?: string;
}

export interface LoginInput {
  email: string;
  password: string;
  organizationSlug?: string;
}

@Injectable()
export class AuthService {
  private readonly logger = pino({
    name: AuthService.name,
    level: process.env.LOG_LEVEL ?? 'info',
    enabled: process.env.NODE_ENV !== 'test',
  });

  constructor(
    @Inject(LoginRateLimitService) private readonly rateLimit: LoginRateLimitService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MfaService) private readonly mfa: MfaService,
  ) {}

  async login(input: LoginInput, meta: RequestMeta) {
    const email = input.email.trim().toLowerCase();
    if (await this.rateLimit.isBlocked(email, meta.ip)) throw rateLimited();

    const sys = systemContext('auth-login', meta.requestId);
    const users = new UserRepository(sys);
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
      if (user && active.length) {
        const organizations = new OrganizationRepository(sys);
        const activeOrganizations: typeof active = [];
        for (const membership of active) {
          const organization = await organizations.findById(membership.organizationId);
          if (organization?.status === 'active') activeOrganizations.push(membership);
        }
        const reason = loginFailureReason(user.status, verification.valid, selected !== undefined);
        try {
          await withSystemTx(sys, async (tx) => {
            for (const membership of activeOrganizations) {
              await this.audit.record(
                sys,
                'auth.login_failed',
                {
                  organizationId: membership.organizationId,
                  actorUserId: user.id,
                  targetId: user.id,
                  payload: { userId: user.id, email, reason },
                },
                meta,
                tx,
              );
            }
          });
        } catch (error) {
          this.logger.warn(
            {
              email_masked: maskAuditEmail(email),
              ip: meta.ip,
              errorClass: error instanceof Error ? error.name : typeof error,
            },
            'auth.login_failed audit append failed',
          );
        }
      } else if (!user) {
        this.logger.warn(
          { email_masked: maskAuditEmail(email), ip: meta.ip },
          'auth.login_failed unknown email',
        );
      }
      if (await this.rateLimit.isBlocked(email, meta.ip)) throw rateLimited();
      throw unauthenticated();
    }

    await this.rateLimit.clear(email, meta.ip);
    const rehashed = verification.needsRehash ? await hashPassword(input.password) : null;
    if (user.mfaEnabled) {
      if (rehashed) {
        await withSystemTx(sys, async (tx) => {
          await new UserRepository(sys, tx).updatePasswordHash(user.id, rehashed);
        });
      }
      const mfaPending = await this.mfa.createPendingChallenge(user.id, selected.organizationId, meta);
      return { mfaPending, body: { mfa_required: true as const } };
    }

    const cookies = await withSystemTx(sys, async (tx) => {
      const txUsers = new UserRepository(sys, tx);
      const txSessions = new SessionSystemRepository(sys, tx);
      if (rehashed) await txUsers.updatePasswordHash(user.id, rehashed);
      await txUsers.touchLastLogin(user.id);
      const nextCookies = await createAuthSession(txSessions, user.id, selected.organizationId, meta);
      await this.audit.record(
        tenantContext(selected.organizationId, user.id, meta.requestId),
        'auth.login',
        {
          actorUserId: user.id,
          payload: { userId: user.id, organizationId: selected.organizationId, mfa: false },
        },
        meta,
        tx,
      );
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
      mfa_enabled: user.mfaEnabled,
      mfa_required: (current.role === 'owner' || current.role === 'admin') && !user.mfaEnabled,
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
      mfaVerifiedAt: s.mfaVerifiedAt,
    }));
  }

  async changePassword(
    ctx: TenantContext,
    actor: RequestActor,
    currentSessionId: string,
    currentPassword: string,
    nextPassword: string,
    meta: RequestMeta,
  ) {
    const sys = systemContext('auth-password-change', meta.requestId);
    return withSystemTx(sys, async (tx) => {
      const users = new UserRepository(sys, tx);
      const user = await users.findById(actor.userId);
      if (
        !user ||
        user.status !== 'active' ||
        !(await verifyPassword(currentPassword, user.passwordHash)).valid
      ) {
        throw new AppError(ErrorCodes.UNAUTHENTICATED, 'Mật khẩu hiện tại không hợp lệ', 401);
      }
      await users.updatePasswordHash(user.id, await hashPassword(nextPassword));
      const revoked = await new SessionSystemRepository(sys, tx).revokeAllForUser(user.id, currentSessionId);
      await this.audit.record(
        ctx,
        'auth.sessions_revoked_on_credential_change',
        { actorUserId: user.id, targetId: user.id, payload: { reason: 'password_changed', count: revoked } },
        meta,
        tx,
      );
      return { password_changed: true, revoked_sessions: revoked };
    });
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
      await this.audit.record(
        ctx,
        'auth.session.revoke',
        {
          actorUserId: actor.userId,
          targetId: targetSessionId,
          payload: { self: targetSessionId === currentSessionId },
        },
        meta,
        tx,
      );
      return { revoked: true, current: targetSessionId === currentSessionId };
    });
  }

  async logout(ctx: TenantContext, actor: RequestActor, sessionId: string, meta: RequestMeta) {
    const sys = systemContext('auth-logout', meta.requestId);
    await withSystemTx(sys, async (tx) => {
      await new SessionSystemRepository(sys, tx).revoke(sessionId);
      await this.audit.record(
        ctx,
        'auth.logout',
        { actorUserId: actor.userId, targetId: sessionId },
        meta,
        tx,
      );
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
      const nextCookies = await createAuthSession(
        sessions,
        actor.userId,
        target.organizationId,
        meta,
        actor.mfaEnabled,
      );
      await this.audit.record(
        ctx,
        'auth.switch_org',
        {
          actorUserId: actor.userId,
          targetId: target.organizationId,
          payload: { fromOrganizationId: ctx.organizationId, toOrganizationId: target.organizationId },
        },
        meta,
        tx,
      );
      return nextCookies;
    });
    return { cookies, organization: target.organization, role: target.role };
  }
}

function loginFailureReason(
  userStatus: string,
  passwordValid: boolean,
  hasSelectedOrganization: boolean,
): string {
  if (userStatus !== 'active') return 'user_disabled';
  if (!passwordValid) return 'invalid_password';
  if (!hasSelectedOrganization) return 'organization_unavailable';
  return 'invalid_credentials';
}

function unauthenticated(): AppError {
  return new AppError(ErrorCodes.UNAUTHENTICATED, 'Email hoặc mật khẩu không đúng', 401);
}

function rateLimited(): AppError {
  return new AppError(ErrorCodes.RATE_LIMITED, 'Thử đăng nhập quá nhiều lần. Vui lòng thử lại sau.', 429);
}
