import { Inject, Injectable } from '@nestjs/common';
import { generateCsrfToken, generateSessionToken, hashSessionToken } from '@phobo/auth';
import {
  MfaChallengeSystemRepository,
  SessionSystemRepository,
  UserRepository,
  withSystemTx,
} from '@phobo/database';
import {
  AppError,
  ErrorCodes,
  createSecretBox,
  createTotpUri,
  generateTotpSecret,
  systemContext,
  tenantContext,
  verifyTotpCode,
  type TenantContext,
} from '@phobo/shared';
import { AuditService } from '../audit/audit.service.js';
import { getConfig } from '../config.js';
import type { AuthCookies, RequestMeta } from './auth.service.js';
import type { RequestActor } from './auth.types.js';
import { LoginRateLimitService } from './rate-limit.service.js';

const MFA_CHALLENGE_TTL_MS = 5 * 60_000;

export interface MfaPendingCookie {
  token: string;
  expiresAt: Date;
}

class InvalidMfaCode extends Error {}

@Injectable()
export class MfaService {
  constructor(
    @Inject(LoginRateLimitService) private readonly rateLimit: LoginRateLimitService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async createPendingChallenge(
    userId: string,
    organizationId: string,
    meta: RequestMeta,
  ): Promise<MfaPendingCookie> {
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + MFA_CHALLENGE_TTL_MS);
    const sys = systemContext('auth-mfa-challenge-create', meta.requestId);
    await withSystemTx(sys, async (tx) => {
      await new MfaChallengeSystemRepository(sys, tx).create({
        userId,
        organizationId,
        tokenHash: hashSessionToken(token),
        ip: meta.ip,
        userAgent: meta.userAgent,
        expiresAt,
      });
    });
    return { token, expiresAt };
  }

  async setup(ctx: TenantContext, actor: RequestActor, meta: RequestMeta) {
    const secretBase32 = generateTotpSecret();
    const sys = systemContext('auth-mfa-setup', meta.requestId);
    const result = await withSystemTx(sys, async (tx) => {
      const users = new UserRepository(sys, tx);
      const user = await users.findById(actor.userId);
      if (!user || user.status !== 'active') throw unauthenticated();
      if (user.mfaEnabled) throw mfaAlreadyEnabled();
      const secretEnc = this.secretBox().seal(secretBase32, mfaAad(user.id));
      if (!(await users.startMfaSetup(user.id, secretEnc))) throw mfaAlreadyEnabled();
      await this.audit.record(
        ctx,
        'auth.mfa_setup_started',
        { actorUserId: user.id, targetId: user.id },
        meta,
        tx,
      );
      return { otpauth_uri: createTotpUri(secretBase32, user.email), secret_base32: secretBase32 };
    });
    return result;
  }

  async verifySetup(
    ctx: TenantContext,
    actor: RequestActor,
    currentSessionId: string,
    code: string,
    meta: RequestMeta,
  ) {
    await this.ensureNotBlocked(actor.userId, meta.ip);
    const sys = systemContext('auth-mfa-verify', meta.requestId);
    try {
      const result = await withSystemTx(sys, async (tx) => {
        const users = new UserRepository(sys, tx);
        const user = await users.findById(actor.userId);
        if (!user || user.status !== 'active') throw unauthenticated();
        if (user.mfaEnabled) throw mfaAlreadyEnabled();
        if (!user.mfaSecretEnc) throw new InvalidMfaCode();
        const secret = this.secretBox().open(user.mfaSecretEnc, mfaAad(user.id)).plain;
        const step = verifyTotpCode(secret, code);
        if (step === null) throw new InvalidMfaCode();
        if (!(await users.enableMfaWithStep(user.id, user.mfaSecretEnc, step))) throw new InvalidMfaCode();

        const sessions = new SessionSystemRepository(sys, tx);
        if ((await sessions.markMfaVerified(currentSessionId)) !== 1) throw unauthenticated();
        const revoked = await sessions.revokeAllForUser(user.id, currentSessionId);
        await this.audit.record(
          ctx,
          'auth.mfa_enabled',
          { actorUserId: user.id, targetId: user.id },
          meta,
          tx,
        );
        if (revoked > 0) {
          await this.audit.record(
            ctx,
            'auth.session.revoke',
            { actorUserId: user.id, payload: { reason: 'mfa_enabled' } },
            meta,
            tx,
          );
        }
        return { mfa_enabled: true, revoked_sessions: revoked };
      });
      await this.rateLimit.clear(mfaKey(actor.userId), meta.ip);
      return result;
    } catch (error) {
      if (error instanceof InvalidMfaCode) {
        return this.rejectInvalidCode(actor.userId, ctx.organizationId, meta);
      }
      throw error;
    }
  }

  async challenge(rawToken: string, code: string, meta: RequestMeta) {
    const tokenHash = hashSessionToken(rawToken);
    const lookupCtx = systemContext('auth-mfa-challenge-lookup', meta.requestId);
    const initial = await new MfaChallengeSystemRepository(lookupCtx).findByTokenHash(tokenHash);
    if (!isUsableChallenge(initial)) throw challengeExpired();
    await this.ensureNotBlocked(initial.userId, meta.ip);

    try {
      const result = await withSystemTx(lookupCtx, async (tx) => {
        const challenges = new MfaChallengeSystemRepository(lookupCtx, tx);
        const challenge = await challenges.findByTokenHash(tokenHash);
        if (!isUsableChallenge(challenge)) throw challengeExpired();

        const users = new UserRepository(lookupCtx, tx);
        const user = await users.findById(challenge.userId);
        if (!user || user.status !== 'active' || !user.mfaEnabled || !user.mfaSecretEnc)
          throw challengeExpired();
        const memberships = await users.listMembershipsForUser(user.id);
        const selected = memberships.find(
          (membership) =>
            membership.organizationId === challenge.organizationId &&
            membership.acceptedAt !== null &&
            membership.disabledAt === null,
        );
        if (!selected) throw challengeExpired();

        const secret = this.secretBox().open(user.mfaSecretEnc, mfaAad(user.id)).plain;
        const step = verifyTotpCode(secret, code);
        if (step === null || !(await users.consumeMfaStep(user.id, step))) throw new InvalidMfaCode();
        if (!(await challenges.consume(challenge.id))) throw challengeExpired();

        await users.touchLastLogin(user.id);
        const cookies = await this.createSession(
          new SessionSystemRepository(lookupCtx, tx),
          user.id,
          challenge.organizationId,
          meta,
          true,
        );
        await this.audit.record(
          tenantContext(challenge.organizationId, user.id, meta.requestId),
          'auth.login',
          {
            actorUserId: user.id,
            payload: { userId: user.id, organizationId: challenge.organizationId, mfa: true },
          },
          meta,
          tx,
        );
        return {
          cookies,
          body: {
            user: { id: user.id, email: user.email, displayName: user.displayName },
            organization: selected.organization,
            role: selected.role,
            csrfToken: cookies.csrfToken,
          },
        };
      });
      await this.rateLimit.clear(mfaKey(initial.userId), meta.ip);
      return result;
    } catch (error) {
      if (error instanceof InvalidMfaCode) {
        return this.rejectInvalidCode(initial.userId, initial.organizationId, meta);
      }
      throw error;
    }
  }

  async disable(ctx: TenantContext, actor: RequestActor, code: string, meta: RequestMeta) {
    const sys = systemContext('auth-mfa-disable', meta.requestId);
    if (await new UserRepository(sys).hasActivePrivilegedMembership(actor.userId)) {
      throw new AppError(
        ErrorCodes.MFA_REQUIRED_FOR_ROLE,
        'Không thể tắt MFA khi tài khoản đang là Owner/Admin',
        409,
      );
    }
    await this.ensureNotBlocked(actor.userId, meta.ip);
    try {
      const result = await withSystemTx(sys, async (tx) => {
        const users = new UserRepository(sys, tx);
        if (await users.hasActivePrivilegedMembership(actor.userId)) {
          throw new AppError(
            ErrorCodes.MFA_REQUIRED_FOR_ROLE,
            'Không thể tắt MFA khi tài khoản đang là Owner/Admin',
            409,
          );
        }
        const user = await users.findById(actor.userId);
        if (!user || user.status !== 'active' || !user.mfaEnabled || !user.mfaSecretEnc) {
          throw new InvalidMfaCode();
        }
        const secret = this.secretBox().open(user.mfaSecretEnc, mfaAad(user.id)).plain;
        const step = verifyTotpCode(secret, code);
        if (step === null || !(await users.consumeMfaStep(user.id, step))) throw new InvalidMfaCode();
        if (!(await users.disableMfa(user.id))) throw new InvalidMfaCode();
        await this.audit.record(
          ctx,
          'auth.mfa_disabled',
          { actorUserId: user.id, targetId: user.id },
          meta,
          tx,
        );
        return { mfa_enabled: false };
      });
      await this.rateLimit.clear(mfaKey(actor.userId), meta.ip);
      return result;
    } catch (error) {
      if (error instanceof InvalidMfaCode) {
        return this.rejectInvalidCode(actor.userId, ctx.organizationId, meta);
      }
      throw error;
    }
  }

  private async ensureNotBlocked(userId: string, ip: string): Promise<void> {
    if (await this.rateLimit.isBlocked(mfaKey(userId), ip)) throw mfaRateLimited();
  }

  private async rejectInvalidCode(userId: string, organizationId: string, meta: RequestMeta): Promise<never> {
    const key = mfaKey(userId);
    await this.rateLimit.recordFailure(key, meta.ip);
    if (await this.rateLimit.isBlocked(key, meta.ip)) {
      const sys = systemContext('auth-mfa-rate-limit', meta.requestId);
      await this.audit.record(
        sys,
        'auth.mfa_failed',
        { organizationId, actorUserId: userId, targetId: userId, payload: { reason: 'rate_limit' } },
        meta,
      );
      throw mfaRateLimited();
    }
    throw new AppError(ErrorCodes.MFA_CODE_INVALID, 'Mã MFA không hợp lệ', 401);
  }

  private secretBox() {
    const keys = getConfig().PHOBO_MASTER_KEYS;
    const activeKid = keys.keys().next().value as string | undefined;
    if (!activeKid) throw new Error('PHOBO_MASTER_KEYS không có active kid');
    return createSecretBox(keys, activeKid);
  }

  private async createSession(
    sessions: SessionSystemRepository,
    userId: string,
    organizationId: string,
    meta: RequestMeta,
    mfaVerified: boolean,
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
      mfaVerifiedAt: mfaVerified ? new Date() : null,
    });
    return { sessionToken, csrfToken, expiresAt };
  }
}

function mfaKey(userId: string): string {
  return `mfa:${userId}`;
}

function mfaAad(userId: string): string {
  return `users:${userId}:mfa_secret_enc`;
}

function isUsableChallenge<T extends { expiresAt: Date; consumedAt: Date | null }>(
  challenge: T | null,
  now = new Date(),
): challenge is T & { consumedAt: null } {
  return Boolean(challenge && !challenge.consumedAt && challenge.expiresAt.getTime() > now.getTime());
}

function unauthenticated(): AppError {
  return new AppError(ErrorCodes.UNAUTHENTICATED, 'Chưa đăng nhập hoặc phiên đã hết hạn', 401);
}

function mfaAlreadyEnabled(): AppError {
  return new AppError(ErrorCodes.MFA_ALREADY_ENABLED, 'MFA đã được bật', 409);
}

function challengeExpired(): AppError {
  return new AppError(
    ErrorCodes.MFA_CHALLENGE_EXPIRED,
    'Phiên xác thực MFA đã hết hạn hoặc đã được dùng',
    401,
  );
}

function mfaRateLimited(): AppError {
  return new AppError(ErrorCodes.RATE_LIMITED, 'Thử mã MFA quá nhiều lần. Vui lòng thử lại sau.', 429);
}
