import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { loggerOptions } from '@phobo/shared';
import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/http-exception.filter.js';
import { createWriteRateLimitHook, WriteRateLimiter } from './common/write-rate-limit.js';
import { applyApiSecurityHeaders } from './common/security-headers.js';
import { APP_VERSION, getConfig } from './config.js';

const UUID_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function resolveRequestId(candidate: string | string[] | undefined): string {
  return typeof candidate === 'string' && UUID_REQUEST_ID.test(candidate) ? candidate : randomUUID();
}

export function createFastifyAdapter(source?: NodeJS.ProcessEnv): FastifyAdapter {
  const cfg = getConfig(source);
  return new FastifyAdapter({
    logger: loggerOptions({
      service: 'api',
      version: APP_VERSION,
      level: cfg.LOG_LEVEL,
      pretty: cfg.NODE_ENV === 'development',
    }),
    genReqId: (req: IncomingMessage) => resolveRequestId(req.headers['x-request-id']),
    trustProxy: cfg.TRUST_PROXY,
    // Multipart is streamed independently; ordinary JSON is capped at 1 MiB.
    bodyLimit: 1024 * 1024,
  });
}

/** Tạo app (dùng cho main.ts lẫn integration test). */
export async function createApp(): Promise<NestFastifyApplication> {
  const adapter = createFastifyAdapter();
  const cfg = getConfig();
  const limiter = new WriteRateLimiter(cfg.REDIS_URL);
  adapter.getInstance().addHook('onRequest', (req, reply, done) => {
    void reply.header('x-request-id', req.id);
    done();
  });
  adapter.getInstance().addHook('onSend', (req, reply, _payload, done) => {
    const contentType = String(reply.getHeader('content-type') ?? '');
    const noStoreJson = Boolean(req.cookies?.phobo_sid) && contentType.includes('application/json');
    applyApiSecurityHeaders(reply, cfg.COOKIE_SECURE ?? cfg.NODE_ENV === 'production', noStoreJson);
    done();
  });
  adapter.getInstance().addHook('onClose', (_instance, done) => {
    limiter.close();
    done();
  });
  adapter.getInstance().addHook('onRoute', (route) => {
    if (route.method === 'POST' && /\/media\/?$/.test(route.url)) {
      route.bodyLimit = Math.ceil(1024 * 1024 * 1024 * 1.1);
    }
  });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, { bufferLogs: true });
  await app.register(cookie);
  // Stream file cap is 1 GiB; upload route bodyLimit adds 10% envelope overhead.
  await app.register(multipart, { limits: { files: 1, fileSize: 1024 * 1024 * 1024 } });
  adapter.getInstance().addHook('preHandler', createWriteRateLimitHook(limiter));
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();
  return app;
}
