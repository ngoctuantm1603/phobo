import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import { AuthService, type AuthCookies, type RequestMeta } from './auth.service.js';
import { CsrfExempt, CurrentActor, CurrentTenant, Public } from './auth.decorators.js';
import type { RequestActor } from './auth.types.js';
import { CSRF_COOKIE, SESSION_COOKIE } from './auth.constants.js';
import { getConfig } from '../config.js';
import { Authenticated } from '../rbac/rbac.decorators.js';

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(1024),
  organizationSlug: z.string().min(1).max(100).optional(),
});
const switchSchema = z.object({ organizationId: z.string().uuid() });

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Public()
  @CsrfExempt()
  @HttpCode(200)
  @Post('login')
  async login(
    @Body() raw: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(loginSchema, raw);
    const result = await this.auth.login(input, requestMeta(req));
    setAuthCookies(reply, result.cookies);
    return result.body;
  }

  @HttpCode(200)
  @Authenticated()
  @Post('logout')
  async logout(
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const session = requireSession(req);
    await this.auth.logout(ctx, actor, session.id, requestMeta(req));
    clearAuthCookies(reply);
    return { ok: true };
  }

  @Authenticated()
  @Get('me')
  me(@CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.auth.me(ctx, actor);
  }

  @Authenticated()
  @Get('sessions')
  sessions(@CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.auth.listSessions(ctx, actor);
  }

  @Authenticated()
  @Delete('sessions/:id')
  async revokeSession(
    @Param('id') id: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const current = requireSession(req);
    const result = await this.auth.revokeSession(ctx, actor, id, current.id, requestMeta(req));
    if (result.current) clearAuthCookies(reply);
    return { revoked: true };
  }

  @HttpCode(200)
  @Authenticated()
  @Post('switch-org')
  async switchOrg(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(switchSchema, raw);
    const result = await this.auth.switchOrganization(
      ctx,
      actor,
      requireSession(req).id,
      input.organizationId,
      requestMeta(req),
    );
    setAuthCookies(reply, result.cookies);
    return { organization: result.organization, role: result.role, csrfToken: result.cookies.csrfToken };
  }
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 400, {
      fields: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return parsed.data;
}

function requestMeta(req: FastifyRequest): RequestMeta {
  return { ip: req.ip, userAgent: req.headers['user-agent'] ?? null, requestId: String(req.id) };
}

function requireSession(req: FastifyRequest) {
  if (!req.authSession) throw new AppError(ErrorCodes.UNAUTHENTICATED, 'Phiên không hợp lệ', 401);
  return req.authSession;
}

function cookieSecure(): boolean {
  const cfg = getConfig();
  return cfg.COOKIE_SECURE ?? cfg.NODE_ENV === 'production';
}

function setAuthCookies(reply: FastifyReply, cookies: AuthCookies): void {
  const common = { path: '/', sameSite: 'lax' as const, secure: cookieSecure(), expires: cookies.expiresAt };
  reply.setCookie(SESSION_COOKIE, cookies.sessionToken, { ...common, httpOnly: true });
  reply.setCookie(CSRF_COOKIE, cookies.csrfToken, { ...common, httpOnly: false });
}

function clearAuthCookies(reply: FastifyReply): void {
  const common = { path: '/', sameSite: 'lax' as const, secure: cookieSecure() };
  reply.clearCookie(SESSION_COOKIE, common);
  reply.clearCookie(CSRF_COOKIE, common);
}
