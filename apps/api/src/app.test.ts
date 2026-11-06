import { afterEach, describe, expect, it } from 'vitest';
import { createFastifyAdapter, resolveRequestId } from './app.js';

const VALID_RID = '123e4567-e89b-42d3-a456-426614174000';
const VALID_V7_RID = '019a5514-6d31-7000-8000-000000000001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const key32 = Buffer.alloc(32, 7).toString('base64');
const adapters: ReturnType<typeof createFastifyAdapter>[] = [];

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.getInstance().close()));
});

describe('request id', () => {
  it('giữ X-Request-Id hợp lệ', () => {
    expect(resolveRequestId(VALID_RID)).toBe(VALID_RID);
    expect(resolveRequestId(VALID_V7_RID)).toBe(VALID_V7_RID);
  });

  it('không tin request id sai định dạng', () => {
    const generated = resolveRequestId('attacker-controlled');
    expect(generated).not.toBe('attacker-controlled');
    expect(generated).toMatch(UUID);
  });
});

describe('TRUST_PROXY', () => {
  it('TRUST_PROXY=true dùng IP đầu tiên từ X-Forwarded-For', async () => {
    const adapter = testAdapter(true);
    const fastify = adapter.getInstance();
    fastify.get('/ip', (request) => ({ ip: request.ip }));

    const response = await fastify.inject({
      method: 'GET',
      url: '/ip',
      headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' },
    });

    expect(response.json()).toEqual({ ip: '1.2.3.4' });
  });

  it('TRUST_PROXY=false bỏ qua X-Forwarded-For và dùng socket IP', async () => {
    const adapter = testAdapter(false);
    const fastify = adapter.getInstance();
    fastify.get('/ip', (request) => ({ ip: request.ip }));

    const response = await fastify.inject({
      method: 'GET',
      url: '/ip',
      headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' },
    });

    expect(response.json()).toEqual({ ip: '127.0.0.1' });
  });

  it('mặc định không tin proxy khi TRUST_PROXY không được cấu hình', async () => {
    const adapter = testAdapter();
    const fastify = adapter.getInstance();
    fastify.get('/ip', (request) => ({ ip: request.ip }));

    const response = await fastify.inject({
      method: 'GET',
      url: '/ip',
      headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' },
    });

    expect(response.json()).toEqual({ ip: '127.0.0.1' });
  });
});

function testAdapter(trustProxy?: boolean) {
  const adapter = createFastifyAdapter({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    PHOBO_MASTER_KEYS: `k1:${key32}`,
    SESSION_SECRET: 'x'.repeat(40),
    LOG_LEVEL: 'fatal',
    MFA_ENFORCE: 'false',
    ...(trustProxy === undefined ? {} : { TRUST_PROXY: String(trustProxy) }),
  });
  adapters.push(adapter);
  return adapter;
}
