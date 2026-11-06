import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import { AuthService, type AuthCookies, type RequestMeta } from './auth.service.js';
import { CsrfExempt, CurrentActor, CurrentTenant, MfaExempt, Public } from './auth.decorators.js';
import type { RequestActor } from './auth.types.js';
import { CSRF_COOKIE, MFA_COOKIE, SESSION_COOKIE } from './auth.constants.js';
import { getConfig } from '../config.js';
import { Authenticated } from '../rbac/rbac.decorators.js';
import { MfaService } from './mfa.service.js';

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(1024),
  organizationSlug: z.string().min(1).max(100).optional(),
});
const switchSchema = z.object({ organizationId: z.string().uuid() });
const mfaCodeSchema = z.object({ code: z.string().regex(/^\d{6}$/) });
const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  nextPassword: z.string().min(12).max(1024),
});

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(MfaService) private readonly mfa: MfaService,
  ) {}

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
    const mfaPending = 'mfaPending' in result ? result.mfaPending : undefined;
    if (mfaPending) {
      if (req.cookies?.[SESSION_COOKIE]) clearAuthCookies(reply);
      setMfaCookie(reply, mfaPending.token, mfaPending.expiresAt);
      reply.code(202);
      return result.body;
    }
    if (!result.cookies) throw new Error('AuthService login success thiếu cookies');
    setAuthCookies(reply, result.cookies);
    if (req.cookies?.[MFA_COOKIE]) clearMfaCookie(reply);
    return result.body;
  }

  @Authenticated()
  @MfaExempt()
  @HttpCode(200)
  @Post('mfa/setup')
  setupMfa(
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.mfa.setup(ctx, actor, requestMeta(req));
  }

  @Authenticated()
  @MfaExempt()
  @HttpCode(200)
  @Post('mfa/verify')
  verifyMfa(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(mfaCodeSchema, raw);
    return this.mfa.verifySetup(ctx, actor, requireSession(req).id, input.code, requestMeta(req));
  }

  @Public()
  @CsrfExempt()
  @HttpCode(200)
  @Post('mfa/challenge')
  async challengeMfa(
    @Body() raw: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(mfaCodeSchema, raw);
    const token = req.cookies?.[MFA_COOKIE];
    if (!token) throw new AppError(ErrorCodes.MFA_CHALLENGE_EXPIRED, 'Phiên xác thực MFA đã hết hạn', 401);
    const result = await this.mfa.challenge(token, input.code, requestMeta(req));
    setAuthCookies(reply, result.cookies);
    clearMfaCookie(reply);
    return result.body;
  }

  @Authenticated()
  @HttpCode(200)
  @Post('mfa/disable')
  disableMfa(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(mfaCodeSchema, raw);
    return this.mfa.disable(ctx, actor, input.code, requireSession(req).id, requestMeta(req));
  }

  @HttpCode(200)
  @Authenticated()
  @MfaExempt()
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
    clearMfaCookie(reply);
    return { ok: true };
  }

  @Authenticated()
  @MfaExempt()
  @Get('me')
  me(@CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.auth.me(ctx, actor);
  }

  @Authenticated()
  @MfaExempt()
  @Get('sessions')
  sessions(@CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.auth.listSessions(ctx, actor);
  }

  @Authenticated()
  @HttpCode(200)
  @Post('password/change')
  changePassword(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(passwordChangeSchema, raw);
    return this.auth.changePassword(
      ctx,
      actor,
      requireSession(req).id,
      input.currentPassword,
      input.nextPassword,
      requestMeta(req),
    );
  }

  @Authenticated()
  @MfaExempt()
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

function setMfaCookie(reply: FastifyReply, token: string, expiresAt: Date): void {
  reply.setCookie(MFA_COOKIE, token, {
    path: '/',
    sameSite: 'lax',
    secure: cookieSecure(),
    httpOnly: true,
    expires: expiresAt,
  });
}

function clearMfaCookie(reply: FastifyReply): void {
  reply.clearCookie(MFA_COOKIE, { path: '/', sameSite: 'lax', secure: cookieSecure() });
}
