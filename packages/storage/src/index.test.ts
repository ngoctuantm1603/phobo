import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalDiskStorage, assertValidKey } from './index.js';

let root = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'phobo-storage-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('LocalDiskStorage', () => {
  it('put/get/exists/delete', async () => {
    const s = new LocalDiskStorage(root);
    const r = await s.put('org1/media/a.png', Buffer.from('hello'), 'image/png');
    expect(r.size).toBe(5);
    expect(r.sha256).toHaveLength(64);
    expect((await s.get('org1/media/a.png')).toString()).toBe('hello');
    expect(await s.exists('org1/media/a.png')).toBe(true);
    await s.delete('org1/media/a.png');
    expect(await s.exists('org1/media/a.png')).toBe(false);
  });
  it('từ chối key thoát root', () => {
    expect(() => assertValidKey('../etc/passwd')).toThrow();
    expect(() => assertValidKey('/abs')).toThrow();
    expect(() => assertValidKey('a//b')).toThrow();
  });

  it('opens media with a stream and bounded half-open range reads', async () => {
    const s = new LocalDiskStorage(root);
    const bytes = Buffer.from('0123456789');
    await s.put('org1/media/video.mp4', bytes, 'video/mp4');

    const media = await s.openMedia('org1/media/video.mp4');
    expect(media).toMatchObject({ size: 10, contentType: 'video/mp4', filename: 'video.mp4' });
    expect((await media.slice(2, 7)).toString()).toBe('23456');
    expect(await collect(media.stream())).toEqual(bytes);
    await expect(s.readRange('org1/media/video.mp4', 0, 11)).rejects.toThrow(RangeError);
  });
});

async function collect(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
