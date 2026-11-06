import { Controller, Get, RequestMethod } from '@nestjs/common';
import { MetadataScanner, Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { AdminController } from '../admin/admin.controller.js';
import { AuditController } from '../audit/audit.controller.js';
import { AuthController } from '../auth/auth.controller.js';
import { CampaignsController } from '../campaigns/campaigns.controller.js';
import { ContentController } from '../content/content.controller.js';
import { InsightsController } from '../insights/insights.controller.js';
import { MediaController } from '../media/media.controller.js';
import { MetaController } from '../meta/meta.controller.js';
import { NotificationsController } from '../notifications/notifications.controller.js';
import { OrgController } from '../org/org.controller.js';
import { PageGroupsController, PageTagsController } from '../pages/page-organize.controller.js';
import { PagesController } from '../pages/pages.controller.js';
import { PublicationsController } from '../publications/publications.controller.js';
import { PUBLIC_ROUTE } from '../auth/auth.constants.js';
import { AUTHENTICATED_ROUTE, CAN_ROUTE } from './rbac.constants.js';
import type { CanMetadata } from './rbac.decorators.js';

const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';
const PUBLIC_WHITELIST = new Set([
  'POST /auth/login',
  'POST /auth/mfa/challenge',
  'POST /invitations/:token/accept',
  'GET /meta/connect/callback',
]);

type ControllerLike = { metatype?: { name: string; prototype?: object } | null };

// Keep this list synchronized with controllers: [] in the feature modules.
// Metadata inspection needs neither AppModule compilation nor DB/Redis initialization.
const controllers: ControllerLike[] = [
  AdminController,
  AuditController,
  AuthController,
  CampaignsController,
  ContentController,
  InsightsController,
  MediaController,
  MetaController,
  NotificationsController,
  OrgController,
  PagesController,
  PageGroupsController,
  PageTagsController,
  PublicationsController,
].map((metatype) => ({ metatype }));

describe('API route guard declarations', () => {
  it('mọi route có đúng một trong @Public/@Authenticated/@Can và public whitelist cố định', () => {
    const result = inspectRoutes(controllers, new MetadataScanner(), new Reflector());
    expect(result.issues).toEqual([]);
    expect(new Set(result.publicRoutes)).toEqual(PUBLIC_WHITELIST);
  });

  it('route thiếu decorator fail đúng tên route', () => {
    @Controller('unguarded')
    class UnguardedController {
      @Get('leak')
      leak() {
        return 'bad';
      }
    }

    const scanner = new MetadataScanner();
    const reflector = new Reflector();
    const result = inspectRoutes([{ metatype: UnguardedController }], scanner, reflector);
    expect(result.issues).toContain(
      'GET /unguarded/leak [UnguardedController.leak] thiếu @Public/@Authenticated/@Can',
    );
  });
});

function inspectRoutes(
  controllers: ControllerLike[],
  scanner: MetadataScanner,
  reflector: Reflector,
): { issues: string[]; publicRoutes: string[] } {
  const issues: string[] = [];
  const publicRoutes: string[] = [];

  for (const wrapper of controllers) {
    const controller = wrapper.metatype;
    if (!controller?.prototype) continue;
    const controllerPaths = metadataPaths(Reflect.getMetadata(PATH_METADATA, controller));

    for (const methodName of scanner.getAllMethodNames(controller.prototype)) {
      const handler = (controller.prototype as Record<string, unknown>)[methodName];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      const rawHandlerPath = Reflect.getMetadata(PATH_METADATA, handler);
      if (method === undefined || rawHandlerPath === undefined) continue;

      const targets = [handler, controller];
      const isPublic = Boolean(reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets));
      const isAuthenticated = Boolean(reflector.getAllAndOverride<boolean>(AUTHENTICATED_ROUTE, targets));
      const can = reflector.getAllAndOverride<CanMetadata>(CAN_ROUTE, targets);
      const declarations = Number(isPublic) + Number(isAuthenticated) + Number(Boolean(can));

      for (const controllerPath of controllerPaths) {
        for (const handlerPath of metadataPaths(rawHandlerPath)) {
          const route = `${RequestMethod[method]} ${joinRoute(controllerPath, handlerPath)}`;
          const handlerName = `${controller.name}.${methodName}`;
          if (declarations !== 1) {
            issues.push(
              `${route} [${handlerName}] ${
                declarations === 0
                  ? 'thiếu @Public/@Authenticated/@Can'
                  : 'có nhiều hơn một @Public/@Authenticated/@Can'
              }`,
            );
          }
          if (isPublic) publicRoutes.push(route);
        }
      }
    }
  }

  return { issues: issues.sort(), publicRoutes: publicRoutes.sort() };
}

function metadataPaths(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item ?? ''));
  return [String(value ?? '')];
}

function joinRoute(controllerPath: string, handlerPath: string): string {
  const parts = [controllerPath, handlerPath]
    .flatMap((part) => part.split('/'))
    .map((part) => part.trim())
    .filter(Boolean);
  return '/' + parts.join('/');
}
