import { Controller, Get, Inject } from '@nestjs/common';
import { HealthService } from './health.service.js';
import { Authenticated } from '../rbac/rbac.decorators.js';

@Controller('admin')
export class AdminController {
  // @Inject tường minh: tsx/vitest (esbuild) không emit decorator metadata nên DI theo type không chạy.
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  @Authenticated()
  @Get('health')
  getHealth() {
    return this.health.check();
  }
}
