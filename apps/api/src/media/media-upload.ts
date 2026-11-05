import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform, type Readable, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileTypeFromBuffer } from 'file-type';
import { AppError, ErrorCodes } from '@phobo/shared';

export const IMAGE_MAX_BYTES = 15 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 1024 * 1024 * 1024;
export const DEFAULT_MEDIA_QUOTA_BYTES = 20n * 1024n * 1024n * 1024n;
const SNIFF_BYTES = 4100;

export type UploadKind = 'image' | 'video';

export interface DetectedMedia {
  kind: UploadKind;
  mime: string;
  ext: 'jpg' | 'png' | 'webp' | 'gif' | 'mp4' | 'mov';
}

export interface ReceivedMedia extends DetectedMedia {
  tempDir: string;
  tempPath: string;
  sizeBytes: number;
  sha256: string;
  cleanup(): Promise<void>;
}

export async function receiveMediaStream(stream: Readable): Promise<ReceivedMedia> {
  const tempDir = await mkdtemp(join(tmpdir(), 'phobo-media-'));
  const tempPath = join(tempDir, 'upload.bin');
  const hash = createHash('sha256');
  let sizeBytes = 0;
  let prefix = Buffer.alloc(0);
  let detected: DetectedMedia | undefined;

  const cleanup = () => rm(tempDir, { recursive: true, force: true });
  const detector = new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
      void (async () => {
        sizeBytes += chunk.length;
        if (sizeBytes > VIDEO_MAX_BYTES) throw tooLarge('Video tối đa 1 GB');
        hash.update(chunk);
        if (prefix.length < SNIFF_BYTES) {
          const needed = SNIFF_BYTES - prefix.length;
          prefix = Buffer.concat([prefix, chunk.subarray(0, needed)]);
        }
        if (!detected && prefix.length >= SNIFF_BYTES) detected = await detectMedia(prefix);
        if (detected?.kind === 'image' && sizeBytes > IMAGE_MAX_BYTES) throw tooLarge('Ảnh tối đa 15 MB');
        callback(null, chunk);
      })().catch((error: unknown) => callback(asError(error)));
    },
    flush(callback: TransformCallback) {
      void (async () => {
        if (!detected) detected = await detectMedia(prefix);
        if (detected.kind === 'image' && sizeBytes > IMAGE_MAX_BYTES) throw tooLarge('Ảnh tối đa 15 MB');
        callback();
      })().catch((error: unknown) => callback(asError(error)));
    },
  });

  try {
    await pipeline(stream, detector, createWriteStream(tempPath, { flags: 'wx' }));
    if (!detected) throw unsupportedMedia();
    const value = detected;
    return {
      ...value,
      tempDir,
      tempPath,
      sizeBytes,
      sha256: hash.digest('hex'),
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function detectMedia(prefix: Buffer): Promise<DetectedMedia> {
  const type = await fileTypeFromBuffer(prefix);
  if (!type) throw unsupportedMedia();
  if (type.mime === 'image/jpeg' && (type.ext === 'jpg' || type.ext === 'jpeg')) {
    return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
  }
  if (type.mime === 'image/png' && type.ext === 'png')
    return { kind: 'image', mime: 'image/png', ext: 'png' };
  if (type.mime === 'image/webp' && type.ext === 'webp') {
    return { kind: 'image', mime: 'image/webp', ext: 'webp' };
  }
  if (type.mime === 'image/gif' && type.ext === 'gif')
    return { kind: 'image', mime: 'image/gif', ext: 'gif' };
  if (type.mime === 'video/mp4' && type.ext === 'mp4')
    return { kind: 'video', mime: 'video/mp4', ext: 'mp4' };
  if (type.mime === 'video/quicktime' && type.ext === 'mov') {
    return { kind: 'video', mime: 'video/quicktime', ext: 'mov' };
  }
  throw unsupportedMedia();
}

export function buildMediaStorageKey(
  organizationId: string,
  ext: DetectedMedia['ext'] | 'webp',
  now = new Date(),
  id = randomUUID(),
): string {
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${organizationId}/${yyyy}/${mm}/${id}.${ext}`;
}

export function buildThumbnailKey(originalKey: string): string {
  return originalKey.replace(/\.[a-z0-9]+$/i, '.thumb.webp');
}

export function mediaQuotaBytes(raw = process.env.MEDIA_QUOTA_BYTES_PER_ORG): bigint {
  if (!raw?.trim()) return DEFAULT_MEDIA_QUOTA_BYTES;
  try {
    const value = BigInt(raw.trim());
    return value > 0n ? value : DEFAULT_MEDIA_QUOTA_BYTES;
  } catch {
    return DEFAULT_MEDIA_QUOTA_BYTES;
  }
}

export function assertWithinQuota(
  currentBytes: bigint,
  incomingBytes: number,
  quotaBytes = mediaQuotaBytes(),
): void {
  if (currentBytes + BigInt(incomingBytes) > quotaBytes) {
    throw new AppError(ErrorCodes.VALIDATION, 'Đã vượt quota media của organization', 413, {
      quotaBytes: quotaBytes.toString(),
    });
  }
}

function unsupportedMedia(): AppError {
  return new AppError(ErrorCodes.VALIDATION, 'Chỉ hỗ trợ jpg/png/webp/gif/mp4/mov đúng định dạng thật', 415);
}

function tooLarge(message: string): AppError {
  return new AppError(ErrorCodes.VALIDATION, message, 413);
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
