import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError, ErrorCodes } from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import { getConfig } from '../config.js';
import { MFA_EXEMPT_ROUTE, PUBLIC_ROUTE } from './auth.constants.js';

const MFA_REQUIRED_ROLES = new Set(['owner', 'admin']);

@Injectable()
export class MfaEnforcementGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (!getConfig().MFA_ENFORCE) return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets)) return true;
    if (this.reflector.getAllAndOverride<boolean>(MFA_EXEMPT_ROUTE, targets)) return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const actor = request.actor;
    if (!actor) return true;
    if (MFA_REQUIRED_ROLES.has(actor.role) && !actor.mfaEnabled) {
      throw new AppError(ErrorCodes.MFA_REQUIRED, 'Tài khoản Owner/Admin bắt buộc bật MFA', 403);
    }
    return true;
  }
}
