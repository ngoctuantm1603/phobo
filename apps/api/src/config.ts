import { apiEnvSchema, parseEnv, type ApiEnv } from '@phobo/shared';

let cached: ApiEnv | undefined;

export function getConfig(source?: NodeJS.ProcessEnv): ApiEnv {
  if (source) return parseEnv(apiEnvSchema, source);
  if (!cached) cached = parseEnv(apiEnvSchema, process.env);
  return cached;
}

export const APP_VERSION = process.env.PHOBO_VERSION ?? '0.0.1';
