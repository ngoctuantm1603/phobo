import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentTenant, Public } from '../auth/auth.decorators.js';
import { getConfig } from '../config.js';
import { Can } from '../rbac/rbac.decorators.js';
import { MetaService } from './meta.service.js';

const OAUTH_COOKIE = 'phobo_oauth_state';
const idSchema = z.string().uuid();
const callbackSchema = z.object({
  code: z.string().min(1).max(4096),
  state: z.string().min(20).max(512),
});
const importSchema = z
  .object({
    page_ids: z.array(z.string().min(1).max(256)).min(1).max(100),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.page_ids).size !== value.page_ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['page_ids'], message: 'page_ids bị trùng' });
    }
  });

@Controller('meta')
export class MetaController {
  constructor(@Inject(MetaService) private readonly meta: MetaService) {}

  @Can('meta.connect')
  @Get('connect/start')
  async start(@CurrentTenant() ctx: TenantContext, @Res({ passthrough: true }) reply: FastifyReply) {
    const result = await this.meta.start(ctx);
    reply.setCookie(OAUTH_COOKIE, result.state, {
      path: '/api/v1/meta/connect',
      httpOnly: true,
      sameSite: 'lax',
      secure: cookieSecure(),
      maxAge: result.ttlSec,
    });
    return { url: result.url };
  }

  @Public()
  @Get('connect/callback')
  async callback(@Query() raw: unknown, @Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const query = parse(callbackSchema, raw);
    try {
      const connection = await this.meta.callback(
        query.code,
        query.state,
        req.cookies?.[OAUTH_COOKIE],
        requestMeta(req),
      );
      return reply
        .status(302)
        .header('location', '/meta/connections?connected=' + encodeURIComponent(connection.id))
        .send();
    } finally {
      reply.clearCookie(OAUTH_COOKIE, {
        path: '/api/v1/meta/connect',
        sameSite: 'lax',
        secure: cookieSecure(),
      });
    }
  }

  @Can('meta.connect')
  @Get('connections')
  list(@CurrentTenant() ctx: TenantContext) {
    return this.meta.list(ctx);
  }

  @Can('meta.revoke')
  @Delete('connections/:id')
  revoke(@Param('id') rawId: string, @CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    return this.meta.revoke(ctx, parse(idSchema, rawId), requestMeta(req));
  }

  @Can('page.import')
  @Get('connections/:id/available-pages')
  availablePages(
    @Param('id') rawId: string,
    @Query('cursor') cursor: string | undefined,
    @CurrentTenant() ctx: TenantContext,
  ) {
    if (cursor && cursor.length > 2048) throw validation();
    return this.meta.availablePages(ctx, parse(idSchema, rawId), cursor);
  }

  @Can('page.import')
  @Post('connections/:id/import-pages')
  importPages(
    @Param('id') rawId: string,
    @Body() raw: unknown,
    @CurrentTenant() ctx: TenantContext,
    @Req() req: FastifyRequest,
  ) {
    const body = parse(importSchema, raw);
    return this.meta.importPages(ctx, parse(idSchema, rawId), body.page_ids, requestMeta(req));
  }

  @Can('meta.connect')
  @HttpCode(200)
  @Post('connections/:id/refresh-capabilities')
  refresh(@Param('id') rawId: string, @CurrentTenant() ctx: TenantContext) {
    return this.meta.refreshCapabilities(ctx, parse(idSchema, rawId));
  }
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 400, {
      fields: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}

function validation(): AppError {
  return new AppError(ErrorCodes.VALIDATION, 'Dữ liệu không hợp lệ', 400);
}

function requestMeta(req: FastifyRequest) {
  return {
    ip: req.ip,
    userAgent: req.headers['user-agent'] ?? null,
    requestId: String(req.id),
  };
}

function cookieSecure(): boolean {
  const cfg = getConfig();
  return cfg.COOKIE_SECURE ?? cfg.NODE_ENV === 'production';
}
