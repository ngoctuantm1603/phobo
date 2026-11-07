import type { MediaAsset, MediaKind, MediaStatus, Prisma } from '../generated/prisma/client.js';
import {
  SystemRepository,
  TenantRepository,
  assertTenantRow,
  assertTenantRows,
  clampLimit,
  toPage,
  type CursorQuery,
  type Page,
} from './base.js';

export interface MediaAssetListQuery extends CursorQuery {
  kind?: MediaKind;
  status?: MediaStatus;
  q?: string;
}

export interface CreateMediaAssetInput {
  uploadedBy: string;
  kind: MediaKind;
  storageKey: string;
  originalName: string;
  mime: string;
  sizeBytes: bigint;
  sha256: string;
  probe?: Prisma.InputJsonValue;
}

export interface MediaReadyInput {
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
  thumbnailKey?: string | null;
  probe?: Prisma.InputJsonValue;
}

export interface OrphanMediaRow {
  id: string;
  storageKey: string;
  thumbnailKey: string | null;
}

export class MediaAssetRepository extends TenantRepository {
  async list(query: MediaAssetListQuery = {}): Promise<Page<MediaAsset>> {
    const limit = clampLimit(query.limit);
    const q = query.q?.trim();
    const rows = await this.db.mediaAsset.findMany({
      where: {
        deletedAt: null,
        ...(query.cursor ? { id: { gt: query.cursor } } : {}),
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(q ? { originalName: { contains: q, mode: 'insensitive' } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return toPage(assertTenantRows(rows, this.ctx, 'MediaAsset'), limit);
  }

  async findById(id: string): Promise<MediaAsset | null> {
    const row = await this.db.mediaAsset.findFirst({ where: { id, deletedAt: null } });
    return row ? assertTenantRow(row, this.ctx, 'MediaAsset') : null;
  }

  async findBySha256(sha256: string): Promise<MediaAsset | null> {
    const row = await this.db.mediaAsset.findFirst({ where: { sha256, deletedAt: null } });
    return row ? assertTenantRow(row, this.ctx, 'MediaAsset') : null;
  }

  async create(input: CreateMediaAssetInput): Promise<MediaAsset> {
    const data = {
      organizationId: this.organizationId,
      uploadedBy: input.uploadedBy,
      kind: input.kind,
      storageKey: input.storageKey,
      originalName: input.originalName,
      mime: input.mime,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
      probe: input.probe ?? {},
    } satisfies Prisma.MediaAssetUncheckedCreateInput;
    // Không upsert cập nhật row ACTIVE: hai upload cùng SHA đồng thời không được
    // ghi đè storageKey của nhau (tránh mất file/đọc nhầm metadata).
    await this.db.mediaAsset.updateMany({
      where: { organizationId: this.organizationId, sha256: input.sha256, deletedAt: { not: null } },
      data: {
        organizationId: this.organizationId,
        uploadedBy: input.uploadedBy,
        kind: input.kind,
        storageKey: input.storageKey,
        originalName: input.originalName,
        mime: input.mime,
        sizeBytes: input.sizeBytes,
        sha256: input.sha256,
        probe: input.probe ?? {},
        status: 'processing',
        width: null,
        height: null,
        durationMs: null,
        thumbnailKey: null,
        deletedAt: null,
      },
    });
    await this.db.mediaAsset.createMany({ data: [data], skipDuplicates: true });
    const row = await this.db.mediaAsset.findFirstOrThrow({
      where: { organizationId: this.organizationId, sha256: input.sha256 },
    });
    return assertTenantRow(row, this.ctx, 'MediaAsset');
  }

  async markReady(id: string, input: MediaReadyInput): Promise<MediaAsset | null> {
    const result = await this.db.mediaAsset.updateMany({
      where: { id, deletedAt: null },
      data: {
        status: 'ready',
        width: input.width,
        height: input.height,
        durationMs: input.durationMs,
        thumbnailKey: input.thumbnailKey,
        ...(input.probe !== undefined ? { probe: input.probe } : {}),
      },
    });
    return result.count === 1 ? this.findById(id) : null;
  }

  async markInvalid(id: string, reason: string): Promise<MediaAsset | null> {
    const result = await this.db.mediaAsset.updateMany({
      where: { id, deletedAt: null },
      data: { status: 'invalid', probe: { note: reason.slice(0, 500) } },
    });
    return result.count === 1 ? this.findById(id) : null;
  }

  async softDelete(id: string, now = new Date()): Promise<boolean> {
    return (await this.softDeleteIfUnreferenced(id, now)) === 'deleted';
  }

  async isReferenced(id: string): Promise<boolean> {
    const [versions, variants] = await Promise.all([
      this.db.contentVersionMedia.count({ where: { mediaAssetId: id } }),
      this.db.contentVariantMedia.count({ where: { mediaAssetId: id } }),
    ]);
    return versions + variants > 0;
  }

  async softDeleteIfUnreferenced(id: string, now = new Date()): Promise<'deleted' | 'in_use' | 'not_found'> {
    const exists = await this.db.mediaAsset.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!exists) return 'not_found';

    const result = await this.db.mediaAsset.updateMany({
      where: {
        id,
        deletedAt: null,
        contentVersionMedia: { none: {} },
        contentVariantMedia: { none: {} },
      },
      data: { deletedAt: now },
    });
    return result.count === 1 ? 'deleted' : 'in_use';
  }

  async sumActiveBytes(): Promise<bigint> {
    const result = await this.db.mediaAsset.aggregate({
      where: { deletedAt: null },
      _sum: { sizeBytes: true },
    });
    return result._sum.sizeBytes ?? 0n;
  }
}

export class MediaAssetSystemRepository extends SystemRepository {
  claimProcessing(limit = 20): Promise<MediaAsset[]> {
    return this.db.mediaAsset.findMany({
      where: { status: 'processing', deletedAt: null },
      orderBy: { createdAt: 'asc' },
      take: Math.min(Math.max(Math.trunc(limit), 1), 100),
    });
  }

  findById(id: string): Promise<MediaAsset | null> {
    return this.db.mediaAsset.findFirst({ where: { id, deletedAt: null } });
  }

  markReady(id: string, input: MediaReadyInput): Promise<MediaAsset> {
    return this.db.mediaAsset.update({
      where: { id },
      data: {
        status: 'ready',
        width: input.width,
        height: input.height,
        durationMs: input.durationMs,
        thumbnailKey: input.thumbnailKey,
        ...(input.probe !== undefined ? { probe: input.probe } : {}),
      },
    });
  }

  markInvalid(id: string, reason: string): Promise<MediaAsset> {
    return this.db.mediaAsset.update({
      where: { id },
      data: { status: 'invalid', probe: { note: reason.slice(0, 500) } },
    });
  }

  listOrphanMedia(before: Date, limit = 500): Promise<OrphanMediaRow[]> {
    return this.db.mediaAsset.findMany({
      where: {
        deletedAt: { lt: before },
        contentVersionMedia: { none: {} },
        contentVariantMedia: { none: {} },
      },
      orderBy: { deletedAt: 'asc' },
      take: Math.min(Math.max(Math.trunc(limit), 1), 1000),
      select: { id: true, storageKey: true, thumbnailKey: true },
    });
  }

  deleteOrphanMedia(id: string, before: Date): Promise<number> {
    return this.db.mediaAsset
      .deleteMany({
        where: {
          id,
          deletedAt: { lt: before },
          contentVersionMedia: { none: {} },
          contentVariantMedia: { none: {} },
        },
      })
      .then((result) => result.count);
  }
}
