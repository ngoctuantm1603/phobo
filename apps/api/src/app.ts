import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { randomUUID } from 'node:crypto';
import { PINO_REDACT_PATHS } from '@phobo/shared';
import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/http-exception.filter.js';
import { getConfig } from './config.js';

/** Tạo app (dùng cho main.ts lẫn integration test). */
export async function createApp(): Promise<NestFastifyApplication> {
  const cfg = getConfig();
  const adapter = new FastifyAdapter({
    logger: {
      level: cfg.LOG_LEVEL,
      redact: { paths: PINO_REDACT_PATHS, censor: '***' },
      ...(cfg.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
    },
    genReqId: () => randomUUID(),
    trustProxy: true,
  });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, { bufferLogs: true });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();
  return app;
}
