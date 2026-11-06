import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hashSessionToken } from '@phobo/auth';
import { SessionSystemRepository, UserRepository } from '@phobo/database';
import { AppError, ErrorCodes, systemContext, tenantContext } from '@phobo/shared';
import type { Role } from '@phobo/permissions';
import type { FastifyRequest } from 'fastify';
import { PUBLIC_ROUTE, SESSION_COOKIE, SESSION_TOUCH_INTERVAL_MS } from './auth.constants.js';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const rawToken = request.cookies?.[SESSION_COOKIE];
    if (!rawToken) throw unauthenticated();

    const sys = systemContext('auth-session-guard', String(request.id));
    const sessions = new SessionSystemRepository(sys);
    const users = new UserRepository(sys);
    const session = await sessions.findActiveByTokenHash(hashSessionToken(rawToken));
    if (!session) throw unauthenticated();

    const user = await users.findById(session.userId);
    const memberships = user ? await users.listMembershipsForUser(user.id) : [];
    const membership = memberships.find((m) => m.organizationId === session.organizationId);
    if (!user || user.status !== 'active' || !membership || membership.disabledAt || !membership.acceptedAt) {
      await sessions.revoke(session.id).catch(() => undefined);
      throw unauthenticated();
    }

    request.tenantContext = tenantContext(session.organizationId, user.id, String(request.id));
    request.actor = {
      userId: user.id,
      membershipId: membership.membershipId,
      role: membership.role as Role,
      mfaEnabled: user.mfaEnabled,
    };
    request.authSession = { id: session.id, userId: user.id, organizationId: session.organizationId };

    if (Date.now() - session.lastSeenAt.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
      void sessions.touch(session.id).catch(() => undefined);
    }
    return true;
  }
}

function unauthenticated(): AppError {
  return new AppError(ErrorCodes.UNAUTHENTICATED, 'Chưa đăng nhập hoặc phiên đã hết hạn', 401);
}
