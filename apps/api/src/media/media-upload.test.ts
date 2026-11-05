import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { AppError } from '@phobo/shared';
import {
  DEFAULT_MEDIA_QUOTA_BYTES,
  assertWithinQuota,
  buildMediaStorageKey,
  buildThumbnailKey,
  mediaQuotaBytes,
  receiveMediaStream,
} from './media-upload.js';

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082',
  'hex',
);

describe('MEDIA-01 upload helpers', () => {
  it('key luôn chứa prefix org/yyyy/mm, không dùng original filename', () => {
    const key = buildMediaStorageKey(
      '018f0000-0000-7000-8000-000000000001',
      'png',
      new Date('2026-11-05T12:00:00Z'),
      '018f0000-0000-7000-8000-000000000099',
    );
    expect(key).toBe('018f0000-0000-7000-8000-000000000001/2026/11/018f0000-0000-7000-8000-000000000099.png');
    expect(buildThumbnailKey(key)).toMatch(/\.thumb\.webp$/);
  });

  it('sniff PNG theo magic bytes và tính sha/size', async () => {
    const upload = await receiveMediaStream(Readable.from(PNG_1X1));
    try {
      expect(upload).toMatchObject({
        kind: 'image',
        mime: 'image/png',
        ext: 'png',
        sizeBytes: PNG_1X1.length,
      });
      expect(upload.sha256).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await upload.cleanup();
    }
  });

  it('nội dung executable dù tên ngoài có thể là .png vẫn 415', async () => {
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(5000)]);
    await expect(receiveMediaStream(Readable.from(exe))).rejects.toMatchObject<Partial<AppError>>({
      status: 415,
    });
  });

  it('quota mặc định 20 GiB và vượt quota trả 413', () => {
    expect(mediaQuotaBytes(undefined)).toBe(DEFAULT_MEDIA_QUOTA_BYTES);
    expect(() => assertWithinQuota(900n, 101, 1000n)).toThrowError(AppError);
    try {
      assertWithinQuota(900n, 101, 1000n);
    } catch (error) {
      expect(error).toMatchObject({ status: 413 });
    }
  });
});
