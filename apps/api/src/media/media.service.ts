import { createReadStream } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import {
  JobOutboxRepository,
  MediaAssetRepository,
  type MediaAsset,
  type MediaKind,
  type MediaStatus,
} from '@phobo/database';
import { AppError, ErrorCodes, type TenantContext } from '@phobo/shared';
import { createStorage, type StorageAdapter } from '@phobo/storage';
import sharp from 'sharp';
import type { Readable } from 'node:stream';
import { AuditService } from '../audit/audit.service.js';
import {
  assertWithinQuota,
  buildMediaStorageKey,
  buildThumbnailKey,
  receiveMediaStream,
  type ReceivedMedia,
} from './media-upload.js';

export interface MediaQuery {
  cursor?: string;
  kind?: MediaKind;
  status?: MediaStatus;
  q?: string;
}

@Injectable()
export class MediaService {
  private readonly storage: StorageAdapter;

  constructor(@Inject(AuditService) private readonly audit: AuditService) {
    this.storage = createStorage();
  }

  async upload(ctx: TenantContext, filename: string, stream: Readable) {
    const input = await receiveMediaStream(stream);
    try {
      const repo = new MediaAssetRepository(ctx);
      const duplicate = await repo.findBySha256(input.sha256);
      if (duplicate) return { data: toDto(duplicate), deduplicated: true };
      assertWithinQuota(await repo.sumActiveBytes(), input.sizeBytes);
      const key = buildMediaStorageKey(ctx.organizationId, input.ext);
      await this.storage.putStream(key, createReadStream(input.tempPath), input.mime);
      let row: MediaAsset;
      try {
        row = await repo.create({
          uploadedBy: ctx.userId!,
          kind: input.kind,
          storageKey: key,
          originalName: filename.slice(0, 255),
          mime: input.mime,
          sizeBytes: BigInt(input.sizeBytes),
          sha256: input.sha256,
        });
      } catch (error) {
        await this.storage.delete(key);
        throw error;
      }
      // Upsert có thể gặp upload đồng thời cùng SHA: không xóa storage của row khác.
      if (row.storageKey !== key) {
        await this.storage.delete(key);
        return { data: toDto(row), deduplicated: true };
      }
      if (input.kind === 'image') {
        await this.finishImage(ctx, row, input);
      } else {
        await new JobOutboxRepository(ctx).enqueue({
          kind: 'media_process',
          aggregateId: row.id,
        });
      }
      await this.audit.record(ctx, 'media.upload', {
        targetId: row.id,
        payload: { mediaId: row.id, kind: row.kind, sizeBytes: input.sizeBytes, sha256: input.sha256 },
      });
      return { data: toDto((await repo.findById(row.id)) ?? row), deduplicated: false };
    } finally {
      await input.cleanup();
    }
  }

  private async finishImage(ctx: TenantContext, row: MediaAsset, input: ReceivedMedia) {
    const repo = new MediaAssetRepository(ctx);
    const thumbnailKey = buildThumbnailKey(row.storageKey);
    try {
      const image = sharp(input.tempPath, { failOn: 'error', limitInputPixels: 100_000_000 });
      const meta = await image.metadata();
      if (!meta.width || !meta.height) throw new Error('Không đọc được kích thước ảnh');
      const thumb = await sharp(input.tempPath)
        .rotate()
        .resize({ width: 320, withoutEnlargement: true })
        .webp()
        .toBuffer();
      await this.storage.put(thumbnailKey, thumb, 'image/webp');
      await repo.markReady(row.id, {
        width: meta.width,
        height: meta.height,
        thumbnailKey,
        probe: { format: meta.format },
      });
    } catch (error) {
      await this.storage.delete(thumbnailKey).catch(() => undefined);
      await repo.markInvalid(row.id, error instanceof Error ? error.message : String(error));
    }
  }

  async list(ctx: TenantContext, query: MediaQuery) {
    const page = await new MediaAssetRepository(ctx).list(query);
    return { data: page.data.map(toDto), next_cursor: page.nextCursor };
  }

  async get(ctx: TenantContext, id: string) {
    const row = await this.findVisible(ctx, id);
    return { data: toDto(row) };
  }

  async file(ctx: TenantContext, id: string, thumbnail: boolean) {
    const row = await this.findVisible(ctx, id);
    const key = thumbnail ? row.thumbnailKey : row.storageKey;
    if (!key || !key.startsWith(ctx.organizationId + '/')) throw notFound();
    if (!(await this.storage.exists(key))) throw notFound();
    return {
      stream: await this.storage.streamGet(key),
      contentType: thumbnail ? 'image/webp' : row.mime,
      etag: thumbnail ? `"${row.sha256}-thumb"` : `"${row.sha256}"`,
      sizeBytes: thumbnail ? null : row.sizeBytes,
      kind: thumbnail ? ('image' as const) : row.kind,
      extension: thumbnail ? 'webp' : extensionForMime(row.mime),
    };
  }

  async delete(ctx: TenantContext, id: string) {
    const row = await this.findVisible(ctx, id);
    const repo = new MediaAssetRepository(ctx);
    const result = await repo.softDeleteIfUnreferenced(id);
    if (result === 'in_use') {
      throw new AppError(
        'MEDIA_IN_USE' as never,
        'Media đang được nội dung tham chiếu và chưa thể xóa',
        409,
        { mediaId: id },
      );
    }
    if (result === 'not_found') throw notFound();
    await Promise.all([
      this.storage.delete(row.storageKey),
      ...(row.thumbnailKey ? [this.storage.delete(row.thumbnailKey)] : []),
    ]);
    await this.audit.record(ctx, 'media.delete', { targetId: id, payload: { mediaId: id } });
    return { ok: true };
  }

  private async findVisible(ctx: TenantContext, id: string): Promise<MediaAsset> {
    const row = await new MediaAssetRepository(ctx).findById(id);
    if (!row || !row.storageKey.startsWith(ctx.organizationId + '/')) throw notFound();
    return row;
  }
}

function toDto(row: MediaAsset) {
  return {
    id: row.id,
    organization_id: row.organizationId,
    uploaded_by: row.uploadedBy,
    kind: row.kind,
    original_name: row.originalName,
    mime: row.mime,
    size_bytes: row.sizeBytes.toString(),
    sha256: row.sha256,
    width: row.width,
    height: row.height,
    duration_ms: row.durationMs,
    status: row.status,
    probe: row.probe,
    has_thumbnail: Boolean(row.thumbnailKey),
    created_at: row.createdAt,
  };
}

function notFound() {
  return new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy media', 404);
}

function extensionForMime(mime: string): string {
  const known: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
  };
  return known[mime.toLowerCase()] ?? 'bin';
}
