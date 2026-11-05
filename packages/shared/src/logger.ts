import { PINO_REDACT_PATHS } from './redact.js';

export interface LoggerOptionsInput {
  service: string;
  version: string;
  level: string;
  pretty?: boolean;
}

/** Common pino-compatible options without making @phobo/shared depend on pino. */
export function loggerOptions(input: LoggerOptionsInput) {
  return {
    level: input.level,
    base: { service: input.service, version: input.version },
    redact: { paths: PINO_REDACT_PATHS, censor: '***' },
    ...(input.pretty ? { transport: { target: 'pino-pretty' } } : {}),
  };
}
