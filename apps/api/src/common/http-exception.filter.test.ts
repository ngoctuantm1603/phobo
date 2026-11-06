import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AppError } from '@phobo/shared';
import { MetaApiError } from '@phobo/meta-adapter';
import { HttpExceptionFilter, toEnvelope, toLogRecord } from './http-exception.filter.js';

describe('toEnvelope', () => {
  it('unconfigured Meta maps to HTTP 503', () => {
    expect(toEnvelope(new MetaApiError('NOT_SENT', 'META_NOT_CONFIGURED'))).toEqual({
      status: 503,
      body: { error: { code: 'META_UNAVAILABLE', message: 'META_NOT_CONFIGURED' } },
    });
  });
  it('AppError giữ code/status', () => {
    const r = toEnvelope(new AppError('TENANT_MISMATCH', 'sai tenant', 403));
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('TENANT_MISMATCH');
  });
  it('HttpException map sang code chuẩn', () => {
    const r = toEnvelope(new NotFoundException('không có'));
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
  });
  it('Fastify body too large maps to 413 envelope', () => {
    expect(toEnvelope(Object.assign(new Error('too large'), { statusCode: 413 }))).toEqual({
      status: 413,
      body: {
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Nội dung yêu cầu vượt quá giới hạn dung lượng' },
      },
    });
  });
  it('lỗi lạ không lộ chi tiết', () => {
    const r = toEnvelope(new Error('postgresql://u:p@host/db'));
    expect(r.status).toBe(500);
    expect(r.body.error.message).not.toContain('postgresql');
  });
});

describe('HttpExceptionFilter log 5xx', () => {
  const SECRET = 'EAAZbQ1x2y3z4a5b6c7d8e9f0g1h2i3j4k5l6m7n8o9p';
  const err = new Error(`Graph call failed: access_token=${SECRET}&fields=id EAA${SECRET}`);

  it('toLogRecord redact token trong message và stack', () => {
    const rec = toLogRecord(err);
    expect(JSON.stringify(rec)).not.toContain(SECRET);
    expect(rec.err).toContain('access_token=***');
  });

  it('log đi qua request.log (pino) và không chứa secret; 4xx không log', () => {
    const lines: string[] = [];
    const log = { error: (...a: unknown[]) => lines.push(JSON.stringify(a)) };
    const sent: unknown[] = [];
    const reply = { status: () => ({ send: (b: unknown) => sent.push(b) }), log };
    const host = {
      switchToHttp: () => ({ getRequest: () => ({ log }), getResponse: () => reply }),
    } as never;
    const filter = new HttpExceptionFilter();
    filter.catch(err, host);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(SECRET);
    expect(lines[0]).toContain('unhandled 5xx');
    filter.catch(new NotFoundException('x'), host);
    expect(lines).toHaveLength(1);
    expect(sent).toHaveLength(2);
  });
});
