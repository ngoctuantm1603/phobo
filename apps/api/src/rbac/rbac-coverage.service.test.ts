import { Controller, Get, type INestApplication } from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { Authenticated } from './rbac.decorators.js';
import { RbacModule } from './rbac.module.js';

let app: INestApplication | null = null;

afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = null;
});

describe('RBAC boot coverage', () => {
  it('route thiếu declaration làm app init fail với tên route rõ ràng', async () => {
    @Controller('bad')
    class BadController {
      @Get()
      missingDeclaration() {
        return 'bad';
      }
    }
    const moduleRef = await Test.createTestingModule({
      imports: [RbacModule],
      controllers: [BadController],
    }).compile();
    app = moduleRef.createNestApplication(new FastifyAdapter());
    await expect(app.init()).rejects.toThrow(/BadController\.missingDeclaration/);
  });

  it('@Authenticated là declaration explicit hợp lệ cho self-service route', async () => {
    @Controller('self')
    class SelfController {
      @Authenticated()
      @Get()
      me() {
        return 'ok';
      }
    }
    const moduleRef = await Test.createTestingModule({
      imports: [RbacModule],
      controllers: [SelfController],
    }).compile();
    app = moduleRef.createNestApplication(new FastifyAdapter());
    await expect(app.init()).resolves.toBeDefined();
  });
});
