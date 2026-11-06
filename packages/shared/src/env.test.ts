import { describe, expect, it } from 'vitest';
import { apiEnvSchema, masterKeysSchema, parseEnv } from './env.js';

const key32 = Buffer.alloc(32, 7).toString('base64');

describe('masterKeysSchema', () => {
  it('parse nhiều khóa theo kid', () => {
    const keys = masterKeysSchema.parse(`k1:${key32},k2:${key32}`);
    expect([...keys.keys()]).toEqual(['k1', 'k2']);
    expect(keys.get('k1')?.length).toBe(32);
  });
  it('từ chối khóa sai độ dài', () => {
    expect(() => masterKeysSchema.parse('k1:AAAA')).toThrow();
  });
});

describe('parseEnv', () => {
  it('báo lỗi rõ ràng khi thiếu biến', () => {
    expect(() => parseEnv(apiEnvSchema, {})).toThrow(/DATABASE_URL/);
  });
  it('áp mặc định', () => {
    const env = parseEnv(apiEnvSchema, {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
    });
    expect(env.API_PORT).toBe(3000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.AUTH_RATE_LIMIT_MAX_FAILURES).toBe(5);
    expect(env.AUTH_RATE_LIMIT_WINDOW_MIN).toBe(15);
    expect(env.MFA_ENFORCE).toBe(true);
  });
  it('chỉ tin proxy khi TRUST_PROXY=true', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
    };
    expect(parseEnv(apiEnvSchema, { ...base, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(parseEnv(apiEnvSchema, { ...base, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
  });
  it('parse ngưỡng auth cấu hình và chặn tắt MFA ngoài test', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
      AUTH_RATE_LIMIT_MAX_FAILURES: '3',
      AUTH_RATE_LIMIT_WINDOW_MIN: '60',
    };
    expect(parseEnv(apiEnvSchema, base)).toMatchObject({
      AUTH_RATE_LIMIT_MAX_FAILURES: 3,
      AUTH_RATE_LIMIT_WINDOW_MIN: 60,
    });
    expect(() => parseEnv(apiEnvSchema, { ...base, MFA_ENFORCE: 'false' })).toThrow(/MFA_ENFORCE=false/);
    expect(parseEnv(apiEnvSchema, { ...base, NODE_ENV: 'test', MFA_ENFORCE: 'false' }).MFA_ENFORCE).toBe(
      false,
    );
  });
});
