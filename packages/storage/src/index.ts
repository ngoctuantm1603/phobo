import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// StorageAdapter (REVIEW-v0.1 SHOULD #13): DB chỉ lưu storage_key; đổi S3 không đổi domain model.
export interface StorageAdapter {
  put(key: string, data: Buffer, contentType: string): Promise<{ key: string; size: number; sha256: string }>;
  putStream(
    key: string,
    data: Readable,
    contentType: string,
  ): Promise<{ key: string; size: number; sha256: string }>;
  get(key: string): Promise<Buffer>;
  streamGet(key: string): Promise<Readable>;
  readRange(key: string, start: number, end: number): Promise<Buffer>;
  openMedia(key: string): Promise<StorageMediaHandle>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export interface StorageMediaHandle {
  size: number;
  contentType: string;
  filename: string;
  stream(): Readable;
  /** Reads [start, end), so the returned buffer is never larger than end - start. */
  slice(start: number, end: number): Promise<Buffer>;
}

const KEY_RE = /^[a-z0-9][a-z0-9/_.-]{0,254}$/;

export function assertValidKey(key: string): void {
  if (!KEY_RE.test(key) || key.includes('..') || key.includes('//')) {
    throw new Error(`storage key không hợp lệ: ${key}`);
  }
}

export class LocalDiskStorage implements StorageAdapter {
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }
  private pathFor(key: string): string {
    assertValidKey(key);
    const p = normalize(join(this.root, key));
    if (!p.startsWith(this.root + sep)) throw new Error('storage key thoát khỏi root');
    return p;
  }
  async put(key: string, data: Buffer, _contentType: string) {
    const p = this.pathFor(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
    return { key, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  }
  async putStream(key: string, data: Readable, _contentType: string) {
    const p = this.pathFor(key);
    await mkdir(dirname(p), { recursive: true });
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    await pipeline(data, meter, createWriteStream(p, { flags: 'w' }));
    return { key, size, sha256: hash.digest('hex') };
  }
  async get(key: string) {
    return readFile(this.pathFor(key));
  }
  async streamGet(key: string): Promise<Readable> {
    return createReadStream(this.pathFor(key));
  }
  async readRange(key: string, start: number, end: number): Promise<Buffer> {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      throw new RangeError('storage range không hợp lệ');
    }
    const path = this.pathFor(key);
    const info = await stat(path);
    if (end > info.size) throw new RangeError('storage range vượt kích thước file');
    const length = end - start;
    if (length === 0) return Buffer.alloc(0);
    const handle = await open(path, 'r');
    try {
      const result = Buffer.allocUnsafe(length);
      let offset = 0;
      while (offset < length) {
        const { bytesRead } = await handle.read(result, offset, length - offset, start + offset);
        if (bytesRead === 0) throw new Error('storage file kết thúc trước range yêu cầu');
        offset += bytesRead;
      }
      return result;
    } finally {
      await handle.close();
    }
  }
  async openMedia(key: string): Promise<StorageMediaHandle> {
    const path = this.pathFor(key);
    const info = await stat(path);
    if (!Number.isSafeInteger(info.size) || info.size <= 0)
      throw new Error('storage media rỗng hoặc quá lớn');
    return {
      size: info.size,
      contentType: contentTypeForKey(key),
      filename: basename(key),
      stream: () => createReadStream(path),
      slice: (start, end) => this.readRange(key, start, end),
    };
  }
  async delete(key: string) {
    await rm(this.pathFor(key), { force: true });
  }
  async exists(key: string) {
    try {
      await stat(this.pathFor(key));
      return true;
    } catch {
      return false;
    }
  }
}

function contentTypeForKey(key: string): string {
  const known: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
  };
  return known[extname(key).toLowerCase()] ?? 'application/octet-stream';
}

export function createStorage(env: { MEDIA_PATH?: string } = process.env): StorageAdapter {
  return new LocalDiskStorage(env.MEDIA_PATH?.trim() || '/var/phobo/media');
}
