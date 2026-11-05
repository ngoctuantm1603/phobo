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

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().optional(),
  PHOBO_MASTER_KEYS: masterKeysSchema,
  SESSION_SECRET: z.string().min(32),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export const apiEnvSchema = baseEnvSchema.extend({
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  MEDIA_PATH: z.string().trim().min(1).default('/var/phobo/media'),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;
export type ApiEnv = z.infer<typeof apiEnvSchema>;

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
