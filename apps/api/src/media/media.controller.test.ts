import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { tenantContext } from '@phobo/shared';
import { MediaController, parseByteRange } from './media.controller.js';

const id = '33333333-3333-4333-8333-333333333333';
const ctx = tenantContext('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');

describe('MediaController file hardening', () => {
  it('parse Range hỗ trợ bounded/open/suffix và từ chối multi-range', () => {
    expect(parseByteRange('bytes=2-5', 10)).toEqual({ start: 2, end: 5 });
    expect(parseByteRange('bytes=7-', 10)).toEqual({ start: 7, end: 9 });
    expect(parseByteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(parseByteRange('bytes=1-2,4-5', 10)).toBeNull();
    expect(parseByteRange('bytes=1-2-3', 10)).toBeNull();
    expect(parseByteRange('bytes=10-', 10)).toBeNull();
  });

  it('video Range trả 206 + nosniff + UUID filename, không dùng original_name', async () => {
    const media = {
      file: vi.fn(async () => ({
        stream: Readable.from(Buffer.from('0123456789')),
        contentType: 'video/mp4',
        etag: '"etag"',
        sizeBytes: 10n,
        kind: 'video',
        extension: 'mp4',
      })),
    };
    const controller = new MediaController(media as never);
    const headers = new Map<string, string>();
    const reply = {
      statusCode: 200,
      payload: undefined as unknown,
      header(name: string, value: string) {
        headers.set(name.toLowerCase(), String(value));
        return this;
      },
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      send(payload?: unknown) {
        this.payload = payload;
        return this;
      },
    };
    await controller.file(ctx, id, { headers: { range: 'bytes=2-5' } } as never, reply as never);
    expect(reply.statusCode).toBe(206);
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('content-disposition')).toBe(`inline; filename="${id}.mp4"`);
    expect(headers.get('accept-ranges')).toBe('bytes');
    expect(headers.get('content-range')).toBe('bytes 2-5/10');
    expect(headers.get('content-length')).toBe('4');
    const chunks: Buffer[] = [];
    for await (const chunk of reply.payload as Readable) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString()).toBe('2345');
  });
});
