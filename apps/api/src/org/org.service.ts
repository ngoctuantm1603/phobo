import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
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
  BrandRepository,
  InvitationRepository,
  InvitationSystemRepository,
  MembershipRepository,
  OrganizationRepository,
  SessionRepository,
  SessionSystemRepository,
  UserRepository,
  withSystemTx,
  withTenantTx,
  type AppendAuditInput,
  type SystemTx,
} from '@phobo/database';
import type { Role } from '@phobo/permissions';
import { AppError, ErrorCodes, systemContext, tenantContext, type TenantContext } from '@phobo/shared';
import { getConfig } from '../config.js';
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
  constructor() {}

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
    return withSystemTx(systemContext('org-update', meta.requestId), async (tx) => {
      const repo = new OrganizationRepository(systemContext('org-update', meta.requestId), tx);
      const row = await repo.update(ctx.organizationId, patch);
      await new AuditLogSystemRepository(systemContext('org-update-audit', meta.requestId), tx).append(
        ctx.organizationId,
        {
          actorUserId: actor.userId,
          actorType: 'user',
          action: 'org.update',
          targetType: 'organization',
          targetId: ctx.organizationId,
          payload: { changedKeys },
          ip: meta.ip,
          userAgent: meta.userAgent,
        },
      );
      return row;
    });
  }

  listBrands(ctx: TenantContext, actor: RequestActor) {
    requireAction(actor.role, 'org.manage');
    return new BrandRepository(ctx).list();
  }

  async getBrand(ctx: TenantContext, actor: RequestActor, id: string) {
    requireAction(actor.role, 'org.manage');
    const row = await new BrandRepository(ctx).findById(id);
    if (!row) throw notFound('Không tìm thấy brand');
    return row;
  }

  async createBrand(ctx: TenantContext, actor: RequestActor, input: BrandInput, meta: RequestMeta) {
    requireAction(actor.role, 'org.manage');
    try {
      return await withTenantTx(ctx, async (tx) => {
        const row = await new BrandRepository(ctx, tx).create(input);
        await new AuditLogRepository(ctx, tx).append(
          auditInput(actor, 'brand.create', 'brand', row.id, { slug: row.slug }, meta),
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
        await new AuditLogRepository(ctx, tx).append(
          auditInput(actor, 'brand.update', 'brand', id, { changedKeys: Object.keys(input) }, meta),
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
      await repo.delete(id);
      await new AuditLogRepository(ctx, tx).append(auditInput(actor, 'brand.delete', 'brand', id, {}, meta));
      return { deleted: true };
    });
  }

  async listMembers(ctx: TenantContext, actor: RequestActor, cursor?: string, limit?: number) {
    requireAction(actor.role, 'org.manage');
    const page = await new MembershipRepository(ctx).list({ cursor, limit });
    return {
      data: page.data.map((m) => ({
        id: m.id,
        userId: m.userId,
        email: m.user.email,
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
      const audit = new AuditLogRepository(ctx, tx);
      if (patch.role && patch.role !== target.role) {
        row = await repo.updateRole(id, patch.role);
        await audit.append(
          auditInput(
            actor,
            'member.role_change',
            'membership',
            id,
            { membershipId: id, from: target.role, to: patch.role },
            meta,
          ),
        );
      }
      if (patch.disabled === true && !row.disabledAt) {
        row = await repo.disable(id);
        await new SessionRepository(ctx, tx).revokeAllForUser(row.userId);
        await audit.append(auditInput(actor, 'member.disable', 'membership', id, { membershipId: id }, meta));
      }
      if (patch.disabled === false && row.disabledAt) {
        row = await repo.enable(id);
        await audit.append(auditInput(actor, 'member.enable', 'membership', id, { membershipId: id }, meta));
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
      await new AuditLogRepository(ctx, tx).append(
        auditInput(
          actor,
          'invitation.create',
          'invitation',
          row.id,
          { email_masked: maskEmail(email), role },
          meta,
        ),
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
      await new AuditLogRepository(ctx, tx).append(
        auditInput(actor, 'invitation.revoke', 'invitation', id, {}, meta),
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

      const passwordValid = input.password
        ? (await verifyPassword(input.password, existingUser.passwordHash)).valid
        : false;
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
      const systemDb = tx as unknown as SystemTx;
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
      await new AuditLogSystemRepository(sys, systemDb).append(invitation.organizationId, {
        actorUserId: user.id,
        actorType: 'user',
        action: 'invitation.accept',
        targetType: 'invitation',
        targetId: invitation.id,
        payload: { email_masked: maskEmail(invitation.email), role: invitation.role },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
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

function auditInput(
  actor: RequestActor,
  action: string,
  targetType: string,
  targetId: string,
  payload: NonNullable<AppendAuditInput['payload']>,
  meta: RequestMeta,
) {
  return {
    actorUserId: actor.userId,
    actorType: 'user' as const,
    action,
    targetType,
    targetId,
    payload,
    ip: meta.ip,
    userAgent: meta.userAgent,
  };
}
