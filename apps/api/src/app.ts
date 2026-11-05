import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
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
  // @fastify/cookie augments FastifyInstance; pnpm can expose two structurally different Fastify type copies.
  await app.register(cookie as unknown as Parameters<typeof app.register>[0]);
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();
  return app;
}
