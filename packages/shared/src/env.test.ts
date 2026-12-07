import { describe, expect, it } from 'vitest';
import { apiEnvSchema, masterKeysSchema, parseEnv, workerEnvSchema } from './env.js';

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
  it('selects the AI provider without exposing credentials', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
      NODE_ENV: 'development',
    };
    expect(parseEnv(apiEnvSchema, base)).toMatchObject({ AI_PROVIDER: 'off', XAI_MODEL: 'grok-4.7' });
    expect(parseEnv(apiEnvSchema, { ...base, NODE_ENV: 'test' }).AI_PROVIDER).toBe('fake');
    expect(parseEnv(apiEnvSchema, { ...base, XAI_API_KEY: 'test-key' }).AI_PROVIDER).toBe('grok');
    expect(
      parseEnv(apiEnvSchema, { ...base, XAI_API_KEY: 'test-key', AI_PROVIDER: 'fake' }).AI_PROVIDER,
    ).toBe('fake');
    expect(parseEnv(apiEnvSchema, base).XAI_BASE_URL).toBeUndefined();
    expect(
      parseEnv(apiEnvSchema, { ...base, AI_EXAMPLES_DISABLED_BRANDS: ' a, b, ' }).AI_EXAMPLES_DISABLED_BRANDS,
    ).toEqual(['a', 'b']);
    expect(() => parseEnv(apiEnvSchema, { ...base, AI_PROVIDER: 'grok' })).toThrow(/XAI_API_KEY/);
    expect(() => parseEnv(apiEnvSchema, { ...base, XAI_BASE_URL: 'http://localhost:1234' })).toThrow(
      /XAI_BASE_URL/,
    );
  });
  it('validates WEB_PUBLIC_URL as optional http(s)', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
    };
    expect(parseEnv(apiEnvSchema, base).WEB_PUBLIC_URL).toBeUndefined();
    expect(parseEnv(apiEnvSchema, { ...base, WEB_PUBLIC_URL: 'http://localhost:5173' }).WEB_PUBLIC_URL).toBe(
      'http://localhost:5173',
    );
    expect(() => parseEnv(apiEnvSchema, { ...base, WEB_PUBLIC_URL: 'javascript:alert(1)' })).toThrow();
  });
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
    expect(env.AUTH_RATE_LIMIT_MAX_FAILURES).toBe(5);
    expect(env.AUTH_RATE_LIMIT_WINDOW_MIN).toBe(15);
    expect(env.API_RATE_LIMIT_WRITE_PER_MIN).toBe(120);
    expect(env.API_RATE_LIMIT_UPLOAD_PER_MIN).toBe(30);
    expect(env.API_RATE_LIMIT_HEAVY_PER_MIN).toBe(10);
    expect(env.MFA_ENFORCE).toBe(true);
    expect(env.ALERT_JOB_FAILURES_PER_HOUR).toBe(10);
    expect(env.ALERT_OUTBOX_BACKLOG_COUNT).toBe(50);
    expect(env.ALERT_OUTBOX_BACKLOG_MIN).toBe(10);
    expect(env.INSIGHTS_DROP_PCT).toBe(30);
    expect(env.META_GRAPH_VERSION).toBe('v26.0');
    expect(env.META_SCOPES).toBe('pages_show_list,pages_read_engagement,pages_manage_posts,read_insights');
  });
  it('nhận Meta Graph version cấu hình và áp cùng mặc định cho API/worker', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
    };
    expect(parseEnv(apiEnvSchema, { ...base, META_GRAPH_VERSION: 'v27.0' }).META_GRAPH_VERSION).toBe('v27.0');
    expect(parseEnv(workerEnvSchema, base).META_GRAPH_VERSION).toBe('v26.0');
    expect(() => parseEnv(apiEnvSchema, { ...base, META_GRAPH_VERSION: '27.0' })).toThrow(
      /META_GRAPH_VERSION/,
    );
  });
  it('nhận giá trị 0 để tắt từng nhóm giới hạn ghi, từ chối số âm', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
    };
    expect(
      parseEnv(apiEnvSchema, { ...base, API_RATE_LIMIT_WRITE_PER_MIN: '0' }).API_RATE_LIMIT_WRITE_PER_MIN,
    ).toBe(0);
    expect(() => parseEnv(apiEnvSchema, { ...base, API_RATE_LIMIT_HEAVY_PER_MIN: '-1' })).toThrow();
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
  it('parse ngưỡng cảnh báo vận hành', () => {
    const env = parseEnv(apiEnvSchema, {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
      ALERT_JOB_FAILURES_PER_HOUR: '12',
      ALERT_OUTBOX_BACKLOG_COUNT: '60',
      ALERT_OUTBOX_BACKLOG_MIN: '15',
    });
    expect(env).toMatchObject({
      ALERT_JOB_FAILURES_PER_HOUR: 12,
      ALERT_OUTBOX_BACKLOG_COUNT: 60,
      ALERT_OUTBOX_BACKLOG_MIN: 15,
    });
  });
  it('validates the configurable insights drop threshold', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      PHOBO_MASTER_KEYS: `k1:${key32}`,
      SESSION_SECRET: 'x'.repeat(40),
    };
    expect(parseEnv(apiEnvSchema, { ...base, INSIGHTS_DROP_PCT: '45' }).INSIGHTS_DROP_PCT).toBe(45);
    expect(() => parseEnv(apiEnvSchema, { ...base, INSIGHTS_DROP_PCT: '101' })).toThrow();
  });
});
