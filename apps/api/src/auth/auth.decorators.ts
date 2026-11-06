import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { TenantContext } from '@phobo/shared';
import type { RequestActor } from './auth.types.js';
import { CSRF_EXEMPT_ROUTE, MFA_EXEMPT_ROUTE, PUBLIC_ROUTE } from './auth.constants.js';

export const Public = () => SetMetadata(PUBLIC_ROUTE, true);
export const CsrfExempt = () => SetMetadata(CSRF_EXEMPT_ROUTE, true);
export const MfaExempt = () => SetMetadata(MFA_EXEMPT_ROUTE, true);

export const CurrentTenant = createParamDecorator((_: unknown, ctx: ExecutionContext): TenantContext => {
  const request = ctx.switchToHttp().getRequest<{ tenantContext?: TenantContext }>();
  if (!request.tenantContext) throw new Error('TenantContext chưa được SessionGuard gắn');
  return request.tenantContext;
});

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestActor => {
  const request = ctx.switchToHttp().getRequest<{ actor?: RequestActor }>();
  if (!request.actor) throw new Error('Actor chưa được SessionGuard gắn');
  return request.actor;
});
