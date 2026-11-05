import { Module } from '@nestjs/common';
import { APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { RbacCoverageService } from './rbac-coverage.service.js';
import { RbacGuard } from './rbac.guard.js';

@Module({
  imports: [DiscoveryModule],
  providers: [RbacCoverageService, { provide: APP_GUARD, useClass: RbacGuard }],
})
export class RbacModule {}
