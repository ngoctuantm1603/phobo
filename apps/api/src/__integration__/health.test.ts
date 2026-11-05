import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../app.js';

let app: NestFastifyApplication;

beforeAll(async () => {
  app = await createApp();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
});

describe('GET /api/v1/admin/health', () => {
  it('trả ok khi DB sống', async () => {
    const res = await app
      .getHttpAdapter()
      .getInstance()
      .inject({ method: 'GET', url: '/api/v1/admin/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.db).toBe(true);
    expect(body.status).toBe('ok');
    expect(typeof body.version).toBe('string');
  });
  it('route lạ trả error envelope', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/api/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });
});
