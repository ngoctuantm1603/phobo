import { Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import '@fastify/multipart';
import { z } from 'zod';
import { CurrentTenant } from '../auth/auth.decorators.js';
import { Authenticated, Can } from '../rbac/rbac.decorators.js';
import { MediaService } from './media.service.js';

const kindSchema = z.enum(['image', 'video']);
const statusSchema = z.enum(['processing', 'ready', 'invalid']);
const idSchema = z.string().uuid();

@Controller('media')
export class MediaController {
  constructor(@Inject(MediaService) private readonly media: MediaService) {}

  @Can('media.upload')
  @Post()
  @HttpCode(201)
  async upload(@CurrentTenant() ctx: TenantContext, @Req() req: FastifyRequest) {
    const file = await req.file();
    if (!file) throw new AppError(ErrorCodes.VALIDATION, 'Yêu cầu một file', 400);
    if (file.fieldname !== 'file')
      throw new AppError(ErrorCodes.VALIDATION, 'Trường upload phải là file', 400);
    try {
      return await this.media.upload(ctx, file.filename, file.file);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'FST_REQ_FILE_TOO_LARGE'
      ) {
        throw new AppError(ErrorCodes.VALIDATION, 'File vượt giới hạn 1 GB', 413);
      }
      throw error;
    }
  }

  @Can('media.upload')
  @Get()
  list(
    @CurrentTenant() ctx: TenantContext,
    @Query('cursor') cursor?: string,
    @Query('kind') kind?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    if (kind && !kindSchema.safeParse(kind).success) throw invalidQuery();
    if (status && !statusSchema.safeParse(status).success) throw invalidQuery();
    return this.media.list(ctx, {
      cursor,
      kind: kind as 'image' | 'video' | undefined,
      status: status as 'processing' | 'ready' | 'invalid' | undefined,
      q: q?.slice(0, 200),
    });
  }

  @Authenticated()
  @Get(':id')
  get(@CurrentTenant() ctx: TenantContext, @Param('id') id: string) {
    return this.media.get(ctx, requireId(id));
  }

  @Can('media.upload')
  @Delete(':id')
  delete(@CurrentTenant() ctx: TenantContext, @Param('id') id: string) {
    return this.media.delete(ctx, requireId(id));
  }

  @Authenticated()
  @Get(':id/file')
  async file(
    @CurrentTenant() ctx: TenantContext,
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    await this.send(ctx, requireId(id), false, req, reply);
  }

  @Authenticated()
  @Get(':id/thumbnail')
  async thumbnail(
    @CurrentTenant() ctx: TenantContext,
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    await this.send(ctx, requireId(id), true, req, reply);
  }

  private async send(
    ctx: TenantContext,
    id: string,
    thumbnail: boolean,
    req: FastifyRequest,
    reply: FastifyReply,
  ) {
    const file = await this.media.file(ctx, id, thumbnail);
    reply
      .header('cache-control', 'private, max-age=300')
      .header('etag', file.etag)
      .header('content-type', file.contentType);
    if (req.headers['if-none-match'] === file.etag) {
      file.stream.destroy();
      return reply.status(304).send();
    }
    return reply.send(file.stream);
  }
}

function invalidQuery() {
  return new AppError(ErrorCodes.VALIDATION, 'Bộ lọc media không hợp lệ', 400);
}

function requireId(id: string): string {
  if (!idSchema.safeParse(id).success) throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy media', 404);
  return id;
}
