import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { PUBLIC_ROUTE } from '../auth/auth.constants.js';
import { AUTHENTICATED_ROUTE, CAN_ROUTE } from './rbac.constants.js';
import type { CanMetadata } from './rbac.decorators.js';

const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';

@Injectable()
export class RbacCoverageService implements OnApplicationBootstrap {
  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  onApplicationBootstrap(): void {
    for (const wrapper of this.discovery.getControllers()) {
      const controller = wrapper.metatype;
      if (!controller?.prototype) continue;
      for (const methodName of this.scanner.getAllMethodNames(controller.prototype)) {
        const handler = controller.prototype[methodName] as (...args: unknown[]) => unknown;
        const hasRoute =
          Reflect.getMetadata(PATH_METADATA, handler) !== undefined ||
          Reflect.getMetadata(METHOD_METADATA, handler) !== undefined;
        if (!hasRoute) continue;
        const targets = [handler, controller];
        const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets);
        const permission = this.reflector.getAllAndOverride<CanMetadata>(CAN_ROUTE, targets);
        const authenticatedOnly = this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_ROUTE, targets);
        if (!isPublic && !permission && !authenticatedOnly) {
          throw new Error(
            `RBAC fail-closed: ${controller.name}.${methodName} thiếu @Can/@Authenticated/@Public`,
          );
        }
      }
    }
  }
}
