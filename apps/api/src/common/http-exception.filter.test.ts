import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AppError } from '@phobo/shared';
import { toEnvelope } from './http-exception.filter.js';

describe('toEnvelope', () => {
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
  it('lỗi lạ không lộ chi tiết', () => {
    const r = toEnvelope(new Error('postgresql://u:p@host/db'));
    expect(r.status).toBe(500);
    expect(r.body.error.message).not.toContain('postgresql');
  });
});
