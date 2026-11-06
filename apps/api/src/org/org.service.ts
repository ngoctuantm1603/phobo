import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  generateCsrfToken,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '@phobo/auth';
import {
  BrandRepository,
  InvitationRepository,
  InvitationSystemRepository,
  MembershipRepository,
  OrganizationRepository,
  SessionRepository,
  SessionSystemRepository,
  UserRepository,
  asSystemTx,
  withSystemTx,
  withTenantTx,
} from '@phobo/database';
import type { Role } from '@phobo/permissions';
import { AppError, ErrorCodes, systemContext, tenantContext, type TenantContext } from '@phobo/shared';
import { getConfig } from '../config.js';
import { AuditService } from '../audit/audit.service.js';
import { LoginRateLimitService } from '../auth/rate-limit.service.js';
import type { AuthCookies, RequestMeta } from '../auth/auth.service.js';
import type { RequestActor } from '../auth/auth.types.js';
import { conflict, isUniqueError, maskEmail, notFound, requireAction } from './org.utils.js';

export interface BrandInput {
  name: string;
  slug: string;
  color?: string | null;
}

export interface MemberPatch {
  role?: Role;
  disabled?: boolean;
}

@Injectable()
export class OrgService {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LoginRateLimitService) private readonly rateLimit: LoginRateLimitService,
  ) {}

  async getOrganization(ctx: TenantContext) {
    const row = await new OrganizationRepository(systemContext('org-get', ctx.requestId)).findById(
      ctx.organizationId,
    );
    if (!row) throw notFound('Không tìm thấy organization');
    return { id: row.id, name: row.name, slug: row.slug, timezone: row.timezone, settings: row.settings };
  }

  async updateOrganization(
    ctx: TenantContext,
    actor: RequestActor,
    patch: { name?: string; timezone?: string; settings?: object },
    meta: RequestMeta,
  ) {
    requireAction(actor.role, 'org.manage');
    const changedKeys = Object.keys(patch);
    const sys = systemContext('org-update', meta.requestId);
    return withSystemTx(sys, async (tx) => {
      const repo = new OrganizationRepository(sys, tx);
      const row = await repo.update(ctx.organizationId, patch);
      await this.audit.record(
        ctx,
        'org.update',
        {
          actorUserId: actor.userId,
          targetId: ctx.organizationId,
          payload: { changedKeys },
        },
        meta,
        tx,
      );
      return row;
    });
  }

  listBrands(ctx: TenantContext, actor: RequestActor) {
    requireAction(actor.role, 'brand.view');
    return new BrandRepository(ctx).list();
  }

  async getBrand(ctx: TenantContext, actor: RequestActor, id: string) {
    requireAction(actor.role, 'brand.view');
    const row = await new BrandRepository(ctx).findById(id);
    if (!row) throw notFound('Không tìm thấy brand');
    return row;
  }

  async createBrand(ctx: TenantContext, actor: RequestActor, input: BrandInput, meta: RequestMeta) {
    requireAction(actor.role, 'org.manage');
    try {
      return await withTenantTx(ctx, async (tx) => {
        const row = await new BrandRepository(ctx, tx).create(input);
        await this.audit.record(
          ctx,
          'brand.create',
          { actorUserId: actor.userId, targetId: row.id, payload: { slug: row.slug } },
          meta,
          tx,
        );
        return row;
      });
    } catch (error) {
      if (isUniqueError(error)) throw conflict('Slug brand đã tồn tại trong organization');
      throw error;
    }
  }

  async updateBrand(
    ctx: TenantContext,
    actor: RequestActor,
    id: string,
    input: Partial<BrandInput>,
    meta: RequestMeta,
  ) {
    requireAction(actor.role, 'org.manage');
    try {
      return await withTenantTx(ctx, async (tx) => {
        const repo = new BrandRepository(ctx, tx);
        const before = await repo.findById(id);
        if (!before) throw notFound('Không tìm thấy brand');
        const row = await repo.update(id, input);
        if (!row) throw notFound('Không tìm thấy brand');
        await this.audit.record(
          ctx,
          'brand.update',
          { actorUserId: actor.userId, targetId: id, payload: { changedKeys: Object.keys(input) } },
          meta,
          tx,
        );
        return row;
      });
    } catch (error) {
      if (isUniqueError(error)) throw conflict('Slug brand đã tồn tại trong organization');
      throw error;
    }
  }

  async deleteBrand(ctx: TenantContext, actor: RequestActor, id: string, meta: RequestMeta) {
    requireAction(actor.role, 'org.manage');
    return withTenantTx(ctx, async (tx) => {
      const repo = new BrandRepository(ctx, tx);
      if (!(await repo.findById(id))) throw notFound('Không tìm thấy brand');
      if (await repo.isInUse(id)) {
        throw new AppError(
          ErrorCodes.BRAND_IN_USE,
          'Brand đang được Page, content hoặc campaign sử dụng',
          409,
        );
      }
      await repo.delete(id);
      await this.audit.record(ctx, 'brand.delete', { actorUserId: actor.userId, targetId: id }, meta, tx);
      return { deleted: true };
    });
  }

  async listMembers(ctx: TenantContext, actor: RequestActor, cursor?: string, limit?: number) {
    requireAction(actor.role, 'member.view');
    const page = await new MembershipRepository(ctx).list({ cursor, limit });
    return {
      data: page.data.map((m) => ({
        id: m.id,
        userId: m.userId,
        email: actor.role === 'owner' || actor.role === 'admin' ? m.user.email : maskEmail(m.user.email),
        displayName: m.user.displayName,
        role: m.role,
        acceptedAt: m.acceptedAt,
        disabledAt: m.disabledAt,
      })),
      next_cursor: page.nextCursor,
    };
  }

  async patchMember(
    ctx: TenantContext,
    actor: RequestActor,
    id: string,
    patch: MemberPatch,
    meta: RequestMeta,
  ) {
    requireAction(actor.role, patch.disabled !== undefined ? 'member.disable' : 'org.manage');
    return withTenantTx(ctx, async (tx) => {
      const repo = new MembershipRepository(ctx, tx);
      const target = await repo.findById(id);
      if (!target) throw notFound('Không tìm thấy thành viên');
      const removesOwner =
        target.role === 'owner' && (patch.disabled === true || (patch.role && patch.role !== 'owner'));
      if (removesOwner && (await repo.countActiveByRole('owner')) <= 1)
        throw conflict('Organization phải còn ít nhất một Owner', 'LAST_OWNER');

      let row = target;
      if (patch.role && patch.role !== target.role) {
        row = await repo.updateRole(id, patch.role);
        await this.audit.record(
          ctx,
          'member.role_change',
          {
            actorUserId: actor.userId,
            targetId: id,
            payload: { membershipId: id, from: target.role, to: patch.role },
          },
          meta,
          tx,
        );
      }
      if (patch.disabled === true && !row.disabledAt) {
        row = await repo.disable(id);
        await new SessionRepository(ctx, tx).revokeAllForUser(row.userId);
        await this.audit.record(
          ctx,
          'member.disable',
          { actorUserId: actor.userId, targetId: id, payload: { membershipId: id } },
          meta,
          tx,
        );
      }
      if (patch.disabled === false && row.disabledAt) {
        row = await repo.enable(id);
        await this.audit.record(
          ctx,
          'member.enable',
          { actorUserId: actor.userId, targetId: id, payload: { membershipId: id } },
          meta,
          tx,
        );
      }
      return row;
    });
  }

  async createInvitation(
    ctx: TenantContext,
    actor: RequestActor,
    emailRaw: string,
    role: Role,
    meta: RequestMeta,
  ) {
    requireAction(actor.role, 'member.invite');
    const email = emailRaw.trim().toLowerCase();
    const user = await new UserRepository(
      systemContext('invitation-create-user-check', meta.requestId),
    ).findByEmail(email);
    if (user) {
      const existing = await new MembershipRepository(ctx).findByUser(user.id);
      if (existing && !existing.disabledAt) throw conflict('Email đã là thành viên của organization');
    }
    const token = generateSessionToken();
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60_000);
    const invitation = await withTenantTx(ctx, async (tx) => {
      const invitations = new InvitationRepository(ctx, tx);
      const pending = await invitations.listPending();
      for (const old of pending) {
        if (old.email === email) await invitations.revoke(old.id);
      }
      const row = await new InvitationRepository(ctx, tx).create({
        email,
        role,
        tokenHash,
        invitedBy: actor.userId,
        expiresAt,
      });
      await this.audit.record(
        ctx,
        'invitation.create',
        {
          actorUserId: actor.userId,
          targetId: row.id,
          payload: { email, role },
        },
        meta,
        tx,
      );
      return row;
    });
    return { invitationId: invitation.id, acceptUrl: `/invite/${token}`, expiresAt };
  }

  async listInvitations(ctx: TenantContext, actor: RequestActor) {
    requireAction(actor.role, 'member.invite');
    const rows = await new InvitationRepository(ctx).listPending();
    return rows.map((row) => ({
      id: row.id,
      emailMasked: maskEmail(row.email),
      role: row.role,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    }));
  }

  async revokeInvitation(ctx: TenantContext, actor: RequestActor, id: string, meta: RequestMeta) {
    requireAction(actor.role, 'member.invite');
    return withTenantTx(ctx, async (tx) => {
      const repo = new InvitationRepository(ctx, tx);
      const pending = await repo.listPending();
      if (!pending.some((i) => i.id === id)) throw notFound('Không tìm thấy invitation');
      await repo.revoke(id);
      await this.audit.record(
        ctx,
        'invitation.revoke',
        { actorUserId: actor.userId, targetId: id },
        meta,
        tx,
      );
      return { revoked: true };
    });
  }

  async acceptInvitation(
    token: string,
    input: { displayName?: string; password?: string },
    meta: RequestMeta,
    rawSessionToken?: string,
  ) {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const sys = systemContext('invitation-accept', meta.requestId);
    const invitation = await new InvitationSystemRepository(sys).findActiveByTokenHash(tokenHash);
    if (!invitation) throw notFound('Invitation không tồn tại hoặc đã hết hạn');
    const ctx = tenantContext(invitation.organizationId, null, meta.requestId);
    const existingUser = await new UserRepository(sys).findByEmail(invitation.email);
    let currentSessionId: string | null = null;
    if (existingUser) {
      if (existingUser.status !== 'active') throw existingUserAuthRequired();

      if (rawSessionToken) {
        const sessions = new SessionSystemRepository(sys);
        const session = await sessions.findActiveByTokenHash(hashSessionToken(rawSessionToken));
        if (session?.userId === existingUser.id) {
          const memberships = await new UserRepository(sys).listMembershipsForUser(existingUser.id);
          const currentMembership = memberships.find(
            (membership) =>
              membership.organizationId === session.organizationId &&
              membership.acceptedAt !== null &&
              membership.disabledAt === null,
          );
          if (currentMembership) currentSessionId = session.id;
        }
      }

      let passwordValid = false;
      if (!currentSessionId && input.password) {
        if (await this.rateLimit.isBlocked(invitation.email, meta.ip)) throw invitationRateLimited();
        passwordValid = (await verifyPassword(input.password, existingUser.passwordHash)).valid;
        if (!passwordValid) {
          await this.rateLimit.recordFailure(invitation.email, meta.ip);
          if (await this.rateLimit.isBlocked(invitation.email, meta.ip)) throw invitationRateLimited();
        } else {
          await this.rateLimit.clear(invitation.email, meta.ip);
        }
      }
      if (!currentSessionId && !passwordValid) throw existingUserAuthRequired();
    }
    if (!existingUser && (!input.password || input.password.length < 10 || !input.displayName?.trim())) {
      throw new AppError(
        ErrorCodes.VALIDATION,
        'Người dùng mới cần displayName và password tối thiểu 10 ký tự',
        400,
      );
    }
    const passwordHash = existingUser ? null : await hashPassword(input.password!);
    const cfg = getConfig();
    const sessionToken = generateSessionToken();
    const csrfToken = generateCsrfToken();
    const expiresAt = new Date(Date.now() + cfg.SESSION_TTL_HOURS * 60 * 60_000);

    // Invitation đã xác định tenant: dùng tenant UoW để mọi model tenant-scoped bị ép organization_id.
    const result = await withTenantTx(ctx, async (tx) => {
      const systemDb = asSystemTx(tx);
      const users = new UserRepository(sys, systemDb);
      const user =
        existingUser ??
        (await users.create({
          email: invitation.email,
          passwordHash: passwordHash!,
          displayName: input.displayName!.trim(),
        }));
      const memberships = new MembershipRepository(
        tenantContext(invitation.organizationId, user.id, meta.requestId),
        tx,
      );
      const old = await memberships.findByUser(user.id);
      if (old) {
        if (old.disabledAt) throw conflict('Membership đã bị vô hiệu hóa', 'MEMBERSHIP_DISABLED');
        if (old.role !== invitation.role) await memberships.updateRole(old.id, invitation.role);
      } else {
        await memberships.create({
          userId: user.id,
          role: invitation.role,
          invitedBy: invitation.invitedBy,
          acceptedAt: new Date(),
        });
      }
      const accepted = await new InvitationSystemRepository(sys, systemDb).markAccepted(invitation.id);
      if (accepted !== 1) throw notFound('Invitation không tồn tại hoặc đã hết hạn');
      const sessions = new SessionSystemRepository(sys, systemDb);
      await sessions.create({
        userId: user.id,
        organizationId: invitation.organizationId,
        tokenHash: hashSessionToken(sessionToken),
        ip: meta.ip,
        userAgent: meta.userAgent,
        expiresAt,
      });
      await this.audit.record(
        tenantContext(invitation.organizationId, user.id, meta.requestId),
        'invitation.accept',
        {
          actorUserId: user.id,
          targetId: invitation.id,
          payload: { email: invitation.email, role: invitation.role },
        },
        meta,
        systemDb,
      );
      return { user };
    });
    if (currentSessionId) await new SessionSystemRepository(sys).revoke(currentSessionId);
    return {
      cookies: { sessionToken, csrfToken, expiresAt } satisfies AuthCookies,
      body: {
        user: { id: result.user.id, email: result.user.email, displayName: result.user.displayName },
        organizationId: invitation.organizationId,
        role: invitation.role,
        csrfToken,
      },
    };
  }
}

function existingUserAuthRequired(): AppError {
  return new AppError(ErrorCodes.UNAUTHENTICATED, 'Cần xác thực tài khoản hiện có để nhận lời mời', 401, {
    reason: 'EXISTING_USER_AUTH_REQUIRED',
  });
}

function invitationRateLimited(): AppError {
  return new AppError(
    ErrorCodes.RATE_LIMITED,
    'Thử xác thực mật khẩu quá nhiều lần. Vui lòng thử lại sau.',
    429,
  );
}
