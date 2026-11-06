import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@phobo/auth';
import { createSystemClient, disconnectPrisma } from '@phobo/database';
import { deleteTestOrgs, deleteTestUsers } from '@phobo/database/testing';
import { systemContext } from '@phobo/shared';
import sharp from 'sharp';
import { createApp } from '../app.js';

const sys = createSystemClient(systemContext('media-e2e-setup'));
const stamp = Date.now();
const password = 'MEDIA-01-Strong-Password!';
const emailA = `media-editor-${stamp}@test.local`;
const emailB = `media-viewer-${stamp}@test.local`;
const emailC = `media-viewer-same-org-${stamp}@test.local`;
let app: Awaited<ReturnType<typeof createApp>>;
let orgA = '';
let orgB = '';
let userA = '';
let userB = '';
let userC = '';
let mediaId = '';
let dir = '';
let originalMediaPath: string | undefined;
let png: Buffer;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'media-e2e-store-'));
  originalMediaPath = process.env.MEDIA_PATH;
  process.env.MEDIA_PATH = dir;
  app = await createApp();
  await app.init();
  png = await sharp({
    create: { width: 300, height: 200, channels: 3, background: { r: 80, g: 120, b: 200 } },
  })
    .png()
    .toBuffer();
  const a = await sys.organization.create({ data: { name: 'Media A', slug: `media-a-${stamp}` } });
  const b = await sys.organization.create({ data: { name: 'Media B', slug: `media-b-${stamp}` } });
  orgA = a.id;
  orgB = b.id;
  const [editor, viewer, viewerSameOrg] = await Promise.all([
    sys.user.create({
      data: { email: emailA, passwordHash: await hashPassword(password), displayName: 'Editor' },
    }),
    sys.user.create({
      data: { email: emailB, passwordHash: await hashPassword(password), displayName: 'Viewer' },
    }),
    sys.user.create({
      data: { email: emailC, passwordHash: await hashPassword(password), displayName: 'Viewer same org' },
    }),
  ]);
  userA = editor.id;
  userB = viewer.id;
  userC = viewerSameOrg.id;
  await sys.membership.createMany({
    data: [
      { organizationId: orgA, userId: userA, role: 'editor', acceptedAt: new Date() },
      { organizationId: orgB, userId: userB, role: 'viewer', acceptedAt: new Date() },
      { organizationId: orgA, userId: userC, role: 'viewer', acceptedAt: new Date() },
    ],
  });
});

afterAll(async () => {
  await app.close();
  await deleteTestOrgs([orgA, orgB]);
  await deleteTestUsers([userA, userB, userC]);
  await disconnectPrisma();
  await rm(dir, { recursive: true, force: true });
  if (originalMediaPath === undefined) delete process.env.MEDIA_PATH;
  else process.env.MEDIA_PATH = originalMediaPath;
});

describe('MEDIA-01 upload/stream/tenant e2e', () => {
  it('upload ảnh → metadata ready/thumbnail; SHA dedupe; stream header', async () => {
    const auth = await login(emailA);
    const created = await upload(auth, png, 'first.png');
    expect(created.statusCode).toBe(201);
    const body = created.json<{
      data: { id: string; width: number; height: number; status: string };
      deduplicated: boolean;
    }>();
    expect(body.deduplicated).toBe(false);
    expect(body.data).toMatchObject({ width: 300, height: 200, status: 'ready' });
    mediaId = body.data.id;
    const duplicate = await upload(auth, png, 'second.png');
    expect(duplicate.statusCode).toBe(201);
    expect(duplicate.json()).toMatchObject({ data: { id: mediaId }, deduplicated: true });
    expect(await sys.mediaAsset.count({ where: { organizationId: orgA } })).toBe(1);

    const file = await app.inject({
      method: 'GET',
      url: `/api/v1/media/${mediaId}/file`,
      headers: { cookie: auth.cookies },
    });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toContain('image/png');
    expect(file.headers['cache-control']).toContain('private');
    expect(file.rawPayload.equals(png)).toBe(true);
    const thumb = await app.inject({
      method: 'GET',
      url: `/api/v1/media/${mediaId}/thumbnail`,
      headers: { cookie: auth.cookies },
    });
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toContain('image/webp');
  });

  it('content executable giả ảnh bị 415', async () => {
    const auth = await login(emailA);
    const res = await upload(auth, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(5000)]), 'bad.png');
    expect(res.statusCode).toBe(415);
  });

  it('API-REV-01 viewer cùng org đọc file được nhưng vẫn không upload', async () => {
    const viewer = await login(emailC);
    const file = await app.inject({
      method: 'GET',
      url: `/api/v1/media/${mediaId}/file`,
      headers: { cookie: viewer.cookies },
    });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(png)).toBe(true);

    const deniedUpload = await upload(viewer, png, 'viewer.png');
    expect(deniedUpload.statusCode).toBe(403);
  });

  it('org khác không được đọc kể cả khi đã đăng nhập', async () => {
    const other = await login(emailB);
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/media/${mediaId}/file`,
      headers: { cookie: other.cookies },
    });
    expect(res.statusCode).toBe(404);
  });

  it('storage key bị sửa sang prefix khác trả 404 và khôi phục', async () => {
    const auth = await login(emailA);
    const original = await sys.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } });
    await sys.mediaAsset.update({
      where: { id: mediaId },
      data: { storageKey: orgB + '/2026/11/bogus.png' },
    });
    try {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/media/${mediaId}/file`,
        headers: { cookie: auth.cookies },
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await sys.mediaAsset.update({ where: { id: mediaId }, data: { storageKey: original.storageKey } });
    }
  });
});

async function login(email: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  });
  expect(res.statusCode).toBe(200);
  const values = res.headers['set-cookie'];
  const cookies = (Array.isArray(values) ? values : values ? [values] : [])
    .map((value) => value.split(';', 1)[0])
    .join('; ');
  return { cookies, csrf: res.json<{ csrfToken: string }>().csrfToken };
}

async function upload(auth: { cookies: string; csrf: string }, buffer: Buffer, filename: string) {
  const boundary = 'media-test-boundary';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`,
  );
  const foot = Buffer.from(`\r\n--${boundary}--\r\n`);
  return app.inject({
    method: 'POST',
    url: '/api/v1/media',
    headers: {
      cookie: auth.cookies,
      'x-csrf-token': auth.csrf,
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([head, buffer, foot]),
  });
}
