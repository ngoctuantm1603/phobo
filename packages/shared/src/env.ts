import { z } from 'zod';

export const masterKeysSchema = z
  .string()
  .min(1)
  .transform((raw, ctx) => {
    const keys = new Map<string, Buffer>();
    for (const part of raw.split(',')) {
      const [kid, b64] = part.trim().split(':');
      if (!kid || !b64) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `PHOBO_MASTER_KEYS phần '${part}' phải dạng kid:base64`,
        });
        continue;
      }
      const buf = Buffer.from(b64, 'base64');
      if (buf.length !== 32) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Khóa '${kid}' phải là 32 byte base64` });
        continue;
      }
      keys.set(kid, buf);
    }
    if (keys.size === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Không có khóa chủ hợp lệ' });
    return keys;
  });

const metaGraphVersionSchema = z
  .string()
  .trim()
  .regex(/^v\d+\.\d+$/, 'META_GRAPH_VERSION phải có dạng vNN.N')
  .default('v26.0');

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().optional(),
  PHOBO_MASTER_KEYS: masterKeysSchema,
  SESSION_SECRET: z.string().min(32),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export const apiEnvSchema = baseEnvSchema
  .extend({
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(12),
    AUTH_RATE_LIMIT_MAX_FAILURES: z.coerce.number().int().min(3).max(100).default(5),
    AUTH_RATE_LIMIT_WINDOW_MIN: z.coerce.number().int().min(1).max(1440).default(15),
    API_RATE_LIMIT_WRITE_PER_MIN: z.coerce.number().int().min(0).default(120),
    API_RATE_LIMIT_UPLOAD_PER_MIN: z.coerce.number().int().min(0).default(30),
    API_RATE_LIMIT_HEAVY_PER_MIN: z.coerce.number().int().min(0).default(10),
    MFA_ENFORCE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    MEDIA_PATH: z.string().trim().min(1).default('/var/phobo/media'),
    META_APP_ID: z.string().trim().min(1).optional(),
    META_APP_SECRET: z.string().trim().min(1).optional(),
    META_GRAPH_VERSION: metaGraphVersionSchema,
    XAI_API_KEY: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined),
    XAI_BASE_URL: z
      .string()
      .url()
      .refine((value) => new URL(value).protocol === 'https:', 'XAI_BASE_URL must use HTTPS')
      .default('https://' + 'api.' + 'x.ai/v1'),
    XAI_MODEL: z.string().trim().min(1).default('grok-4.7'),
    AI_PROVIDER: z.enum(['grok', 'fake', 'off']).optional(),
    AI_EXAMPLES_DISABLED_BRANDS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((slug) => slug.trim())
          .filter(Boolean),
      ),
    META_REDIRECT_URI: z.string().url().default('http://localhost:3000/api/v1/meta/connect/callback'),
    WEB_PUBLIC_URL: z
      .string()
      .url()
      .refine((value) => /^https?:$/.test(new URL(value).protocol), 'WEB_PUBLIC_URL must use http(s)')
      .optional(),
    META_SCOPES: z.string().default('pages_show_list,pages_read_engagement,pages_manage_posts,read_insights'),
    META_OAUTH_STATE_TTL_SEC: z.coerce.number().int().min(60).max(3600).default(600),
    ALERT_JOB_FAILURES_PER_HOUR: z.coerce.number().int().min(1).max(100_000).default(10),
    ALERT_OUTBOX_BACKLOG_COUNT: z.coerce.number().int().min(1).max(1_000_000).default(50),
    INSIGHTS_DROP_PCT: z.coerce.number().min(1).max(100).default(30),
    ALERT_OUTBOX_BACKLOG_MIN: z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .default(10),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => (value === undefined ? undefined : value === 'true')),
  })
  .superRefine((env, ctx) => {
    if (env.AI_PROVIDER === 'grok' && !env.XAI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['XAI_API_KEY'],
        message: 'Grok requires XAI_API_KEY',
      });
    }
    if (!env.MFA_ENFORCE && env.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MFA_ENFORCE'],
        message: 'MFA_ENFORCE=false chỉ được phép khi NODE_ENV=test',
      });
    }
  })
  .transform((env) => ({
    ...env,
    AI_PROVIDER: env.AI_PROVIDER ?? (env.NODE_ENV === 'test' ? 'fake' : env.XAI_API_KEY ? 'grok' : 'off'),
  }));

export const workerEnvSchema = baseEnvSchema.extend({
  MEDIA_PATH: z.string().trim().min(1).default('/var/phobo/media'),
  META_APP_ID: z.string().trim().min(1).optional(),
  META_APP_SECRET: z.string().trim().min(1).optional(),
  META_GRAPH_VERSION: metaGraphVersionSchema,
  OUTBOX_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(2_000),
  OUTBOX_STALE_MS: z.coerce
    .number()
    .int()
    .min(10_000)
    .max(3_600_000)
    .default(5 * 60_000),
  WORKER_CONCURRENCY_PUBLISH: z.coerce.number().int().min(1).max(100).default(1),
  WORKER_CONCURRENCY_RECONCILE: z.coerce.number().int().min(1).max(100).default(2),
  WORKER_CONCURRENCY_INSIGHTS_SYNC: z.coerce.number().int().min(1).max(100).default(2),
  WORKER_CONCURRENCY_MEDIA_PROCESS: z.coerce.number().int().min(1).max(100).default(2),
  WORKER_CONCURRENCY_NOTIFY: z.coerce.number().int().min(1).max(100).default(2),
  WORKER_CONCURRENCY_MAINTENANCE: z.coerce.number().int().min(1).max(100).default(1),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;
export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function parseEnv<T extends z.ZodTypeAny>(
  schema: T,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Cấu hình môi trường không hợp lệ:\n${lines.join('\n')}`);
  }
  return result.data;
}
