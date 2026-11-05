import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { safeEqual } from '@phobo/auth';
import { AppError, ErrorCodes } from '@phobo/shared';
import type { FastifyRequest } from 'fastify';
import { CSRF_COOKIE, CSRF_EXEMPT_ROUTE } from './auth.constants.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (SAFE.has(request.method)) return true;
    const exempt = this.reflector.getAllAndOverride<boolean>(CSRF_EXEMPT_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (exempt) return true;
    const cookie = request.cookies?.[CSRF_COOKIE] ?? '';
    const header = String(request.headers['x-csrf-token'] ?? '');
    if (!cookie || !header || !safeEqual(cookie, header)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'CSRF token không hợp lệ', 403, { reason: 'CSRF' });
    }
    return true;
  }
}
