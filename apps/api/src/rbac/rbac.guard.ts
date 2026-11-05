import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PageGrantRepository } from '@phobo/database';
import { can, MATRIX } from '@phobo/permissions';
import { AppError, ErrorCodes } from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import { PUBLIC_ROUTE } from '../auth/auth.constants.js';
import { AUTHENTICATED_ROUTE, CAN_ROUTE } from './rbac.constants.js';
import type { CanMetadata, PageParam } from './rbac.decorators.js';

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const actor = request.actor;
    if (!actor) throw new AppError(ErrorCodes.UNAUTHENTICATED, 'Chưa đăng nhập hoặc phiên đã hết hạn', 401);

    const permission = this.reflector.getAllAndOverride<CanMetadata>(CAN_ROUTE, targets);
    const authenticatedOnly = this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_ROUTE, targets);
    if (!permission) {
      if (authenticatedOnly) return true;
      throw new Error(
        `RBAC fail-closed: route ${context.getClass().name}.${context.getHandler().name} thiếu @Can/@Authenticated/@Public`,
      );
    }

    const rule = MATRIX[permission.action];
    const pageId = permission.pageParam ? resolvePageId(request, permission.pageParam) : undefined;
    if (rule.grant && !pageId) {
      if (permission.collection && rule.roles.includes(actor.role)) return true;
      if (can(actor, permission.action)) return true;
      throw forbidden(permission.action);
    }
    if (rule.grant && pageId) {
      actor.pageGrants ??= await new PageGrantRepository(request.tenantContext!).mapForUser(actor.userId);
    }
    if (!can(actor, permission.action, pageId ? { pageId } : {})) throw forbidden(permission.action);
    return true;
  }
}

export function resolvePageId(request: FastifyRequest, pageParam: PageParam): string | undefined {
  if (pageParam === 'body.facebook_page_id') {
    const body = request.body as { facebook_page_id?: unknown } | undefined;
    return typeof body?.facebook_page_id === 'string' ? body.facebook_page_id : undefined;
  }
  const params = request.params as Record<string, unknown> | undefined;
  const value = params?.[pageParam];
  return typeof value === 'string' ? value : undefined;
}

function forbidden(action: CanMetadata['action']): AppError {
  return new AppError(ErrorCodes.FORBIDDEN, 'Không có quyền thực hiện thao tác này', 403, { action });
}
