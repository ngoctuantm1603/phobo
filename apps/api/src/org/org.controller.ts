import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import { Roles, type Role } from '@phobo/permissions';
import { CsrfExempt, CurrentActor, CurrentTenant, Public } from '../auth/auth.decorators.js';
import type { RequestActor } from '../auth/auth.types.js';
import type { AuthCookies, RequestMeta } from '../auth/auth.service.js';
import { CSRF_COOKIE, SESSION_COOKIE } from '../auth/auth.constants.js';
import { getConfig } from '../config.js';
import { OrgService } from './org.service.js';
import { SLUG_RE } from './org.utils.js';
import { Authenticated, Can } from '../rbac/rbac.decorators.js';

const roleSchema = z.enum(Roles);
const brandSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(80).regex(SLUG_RE),
  color: z.string().trim().max(32).nullable().optional(),
});
const brandPatchSchema = brandSchema.partial().refine((v) => Object.keys(v).length > 0, 'Patch rỗng');
const orgPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    timezone: z.string().trim().min(1).max(100).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Patch rỗng');
const memberPatchSchema = z
  .object({ role: roleSchema.optional(), disabled: z.boolean().optional() })
  .refine((v) => v.role !== undefined || v.disabled !== undefined, 'Patch rỗng');
const invitationSchema = z.object({ email: z.string().email().max(254), role: roleSchema });
const acceptSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  password: z.string().min(10).max(1024).optional(),
});

@Controller()
export class OrgController {
  constructor(@Inject(OrgService) private readonly org: OrgService) {}

  @Authenticated()
  @Get('org')
  getOrganization(@CurrentTenant() ctx: TenantContext) {
    return this.org.getOrganization(ctx);
  }

  @Can('org.manage')
  @Patch('org')
  updateOrganization(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.org.updateOrganization(ctx, actor, parse(orgPatchSchema, raw), requestMeta(req));
  }

  @Can('brand.view')
  @Get('org/brands')
  listBrands(@CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.org.listBrands(ctx, actor);
  }

  @Can('brand.view')
  @Get('org/brands/:id')
  getBrand(
    @Param('id') id: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    return this.org.getBrand(ctx, actor, id);
  }

  @Can('org.manage')
  @Post('org/brands')
  createBrand(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.org.createBrand(ctx, actor, parse(brandSchema, raw), requestMeta(req));
  }

  @Can('org.manage')
  @Patch('org/brands/:id')
  updateBrand(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.org.updateBrand(ctx, actor, id, parse(brandPatchSchema, raw), requestMeta(req));
  }

  @Can('org.manage')
  @Delete('org/brands/:id')
  deleteBrand(
    @Param('id') id: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.org.deleteBrand(ctx, actor, id, requestMeta(req));
  }

  @Can('member.view')
  @Get('org/members')
  listMembers(
    @Query('cursor') cursor: string | undefined,
    @Query('limit') limitRaw: string | undefined,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
  ) {
    const limit = limitRaw ? z.coerce.number().int().min(1).max(200).parse(limitRaw) : undefined;
    return this.org.listMembers(ctx, actor, cursor, limit);
  }

  @Can('member.disable')
  @Patch('org/members/:id')
  patchMember(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.org.patchMember(ctx, actor, id, parse(memberPatchSchema, raw), requestMeta(req));
  }

  @Can('member.invite')
  @Post('org/invitations')
  createInvitation(
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    const input = parse(invitationSchema, raw);
    return this.org.createInvitation(ctx, actor, input.email, input.role as Role, requestMeta(req));
  }

  @Can('member.invite')
  @Get('org/invitations')
  listInvitations(@CurrentTenant() ctx: TenantContext, @CurrentActor() actor: RequestActor) {
    return this.org.listInvitations(ctx, actor);
  }

  @Can('member.invite')
  @Delete('org/invitations/:id')
  revokeInvitation(
    @Param('id') id: string,
    @CurrentTenant() ctx: TenantContext,
    @CurrentActor() actor: RequestActor,
    @Req() req: FastifyRequest,
  ) {
    return this.org.revokeInvitation(ctx, actor, id, requestMeta(req));
  }

  @Public()
  @CsrfExempt()
  @HttpCode(200)
  @Post('invitations/:token/accept')
  async acceptInvitation(
    @Param('token') token: string,
    @Body() raw: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token))
      throw new AppError(ErrorCodes.NOT_FOUND, 'Invitation không tồn tại hoặc đã hết hạn', 404);
    const result = await this.org.acceptInvitation(
      token,
      parse(acceptSchema, raw),
      requestMeta(req),
      req.cookies?.[SESSION_COOKIE],
    );
    setAuthCookies(reply, result.cookies);
    return result.body;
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

function cookieSecure(): boolean {
  const cfg = getConfig();
  return cfg.COOKIE_SECURE ?? cfg.NODE_ENV === 'production';
}

function setAuthCookies(reply: FastifyReply, cookies: AuthCookies): void {
  const common = { path: '/', sameSite: 'lax' as const, secure: cookieSecure(), expires: cookies.expiresAt };
  reply.setCookie(SESSION_COOKIE, cookies.sessionToken, { ...common, httpOnly: true });
  reply.setCookie(CSRF_COOKIE, cookies.csrfToken, { ...common, httpOnly: false });
}
