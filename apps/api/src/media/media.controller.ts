import { Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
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
      .header('content-type', file.contentType)
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `inline; filename="${id}.${file.extension}"`);
    if (req.headers['if-none-match'] === file.etag) {
      file.stream.destroy();
      return reply.status(304).send();
    }
    if (!thumbnail && file.kind === 'video' && file.sizeBytes !== null) {
      const size = Number(file.sizeBytes);
      reply.header('accept-ranges', 'bytes');
      const requested = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      if (requested) {
        const range = parseByteRange(requested, size);
        if (!range) {
          file.stream.destroy();
          return reply.header('content-range', `bytes */${size}`).status(416).send();
        }
        reply
          .status(206)
          .header('content-range', `bytes ${range.start}-${range.end}/${size}`)
          .header('content-length', String(range.end - range.start + 1));
        return reply.send(sliceReadable(file.stream, range.start, range.end));
      }
      reply.header('content-length', String(size));
    }
    return reply.send(file.stream);
  }
}

export function parseByteRange(value: string, size: number): { start: number; end: number } | null {
  if (!Number.isSafeInteger(size) || size <= 0 || !value.startsWith('bytes=')) return null;
  const spec = value.slice(6).trim();
  if (!spec || spec.includes(',')) return null;
  const [rawStart, rawEnd] = spec.split('-', 2);
  if (rawStart === undefined || rawEnd === undefined) return null;
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd === '' ? size - 1 : Number(rawEnd);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    start >= size
  ) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

function sliceReadable(source: Readable, start: number, end: number): Readable {
  return Readable.from(
    (async function* () {
      let offset = 0;
      for await (const value of source) {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        const chunkStart = offset;
        const chunkEnd = offset + chunk.length - 1;
        offset += chunk.length;
        if (chunkEnd < start) continue;
        if (chunkStart > end) break;
        const from = Math.max(0, start - chunkStart);
        const to = Math.min(chunk.length, end - chunkStart + 1);
        if (to > from) yield chunk.subarray(from, to);
        if (chunkEnd >= end) break;
      }
      source.destroy();
    })(),
  );
}

function invalidQuery() {
  return new AppError(ErrorCodes.VALIDATION, 'Bộ lọc media không hợp lệ', 400);
}

function requireId(id: string): string {
  if (!idSchema.safeParse(id).success) throw new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy media', 404);
  return id;
}
