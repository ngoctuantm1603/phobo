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
  });
});
