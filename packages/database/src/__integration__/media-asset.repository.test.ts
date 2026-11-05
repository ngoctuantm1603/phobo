import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemContext } from '@phobo/shared';
import {
  MediaAssetRepository,
  MediaAssetSystemRepository,
  createSystemClient,
  disconnectPrisma,
} from '../index.js';
import {
  createTestOrgs,
  createTestUser,
  deleteTestUsers,
  expectTenantIsolation,
  tenantCtx,
  tenantDb,
  type TestOrgs,
} from '../testing/index.js';

let orgs: TestOrgs;
let A = '';
let B = '';
const users: string[] = [];
const uploaders = new Map<string, string>();
const sys = createSystemClient(systemContext('media-repository-test'));

beforeAll(async () => {
  orgs = await createTestOrgs(2, 'media');
  [A, B] = orgs.ids as [string, string];
});

afterAll(async () => {
  await orgs.cleanup();
  await deleteTestUsers(users);
  await disconnectPrisma();
});

async function uploaderFor(org: string): Promise<string> {
  const cached = uploaders.get(org);
  if (cached) return cached;
  const user = await createTestUser('media-' + org.slice(0, 6));
  users.push(user.id);
  uploaders.set(org, user.id);
  return user.id;
}

async function mediaFor(org: string, status: 'processing' | 'ready' = 'processing') {
  const repo = new MediaAssetRepository(tenantCtx(org));
  const row = await repo.create({
    uploadedBy: await uploaderFor(org),
    kind: 'image',
    storageKey: `${org}/2026/11/${Date.now()}-${Math.random()}.png`,
    originalName: 'test.png',
    mime: 'image/png',
    sizeBytes: 123n,
    sha256: `${org}-${Date.now()}-${Math.random()}`,
  });
  if (status === 'ready') return (await repo.markReady(row.id, { width: 10, height: 20 }))!;
  return row;
}

describe('MEDIA-01 MediaAssetRepository', () => {
  it('qua tenant isolation harness', async () => {
    await expectTenantIsolation(A, B, {
      model: 'MediaAsset',
      seed: (org) => mediaFor(org),
      readAll: async (org) => (await new MediaAssetRepository(tenantCtx(org)).list()).data,
      mutate: (org, row) =>
        tenantDb(org)
          .mediaAsset.deleteMany({ where: { id: row.id } })
          .then((r) => r.count),
      createFor: async (org, target) =>
        tenantDb(org).mediaAsset.create({
          data: {
            organizationId: target,
            uploadedBy: await uploaderFor(org),
            kind: 'image',
            storageKey: `${target}/x.png`,
            originalName: 'cross.png',
            mime: 'image/png',
            sizeBytes: 1n,
            sha256: `cross-${Date.now()}`,
          } as never,
        }),
    });
  });

  it('dedupe lookup, ready metadata, quota sum và soft delete', async () => {
    const repo = new MediaAssetRepository(tenantCtx(A));
    const row = await mediaFor(A);
    expect((await repo.findBySha256(row.sha256))?.id).toBe(row.id);
    const ready = await repo.markReady(row.id, {
      width: 320,
      height: 180,
      thumbnailKey: `${A}/thumb.webp`,
      probe: { format: 'png' },
    });
    expect(ready).toMatchObject({ status: 'ready', width: 320, height: 180 });
    expect(await repo.sumActiveBytes()).toBeGreaterThanOrEqual(123n);
    expect(await repo.softDelete(row.id)).toBe(true);
    expect(await repo.findById(row.id)).toBeNull();
  });

  it('system claimProcessing chỉ lấy processing chưa xóa', async () => {
    const processing = await mediaFor(B);
    const ready = await mediaFor(B, 'ready');
    const claimed = await new MediaAssetSystemRepository(systemContext('media-processor')).claimProcessing(
      100,
    );
    expect(claimed.some((row) => row.id === processing.id)).toBe(true);
    expect(claimed.some((row) => row.id === ready.id)).toBe(false);
    expect(await sys.mediaAsset.findUnique({ where: { id: processing.id } })).not.toBeNull();
  });

  it('chặn delete media đang được content tham chiếu và orphan cleanup bỏ qua media đó', async () => {
    const media = await mediaFor(A, 'ready');
    const userId = await uploaderFor(A);
    const item = await sys.contentItem.create({
      data: {
        organizationId: A,
        title: 'media-reference-' + Date.now(),
        contentType: 'photo',
        createdBy: userId,
      },
    });
    const version = await sys.contentVersion.create({
      data: {
        organizationId: A,
        contentItemId: item.id,
        versionNo: 1,
        createdBy: userId,
      },
    });
    await sys.contentVersionMedia.create({
      data: {
        organizationId: A,
        contentVersionId: version.id,
        mediaAssetId: media.id,
        sortOrder: 0,
      },
    });

    const tenantRepo = new MediaAssetRepository(tenantCtx(A));
    expect(await tenantRepo.isReferenced(media.id)).toBe(true);
    expect(await tenantRepo.softDeleteIfUnreferenced(media.id)).toBe('in_use');

    const old = new Date('2026-10-01T00:00:00.000Z');
    await sys.mediaAsset.update({ where: { id: media.id }, data: { deletedAt: old } });
    const systemRepo = new MediaAssetSystemRepository(systemContext('media-orphan-test'));
    const orphanIds = (await systemRepo.listOrphanMedia(new Date('2026-11-01T00:00:00.000Z'))).map(
      (row) => row.id,
    );
    expect(orphanIds).not.toContain(media.id);
    expect(await systemRepo.deleteOrphanMedia(media.id, new Date('2026-11-01T00:00:00.000Z'))).toBe(0);
  });
});
