import { Controller, Get, Inject } from '@nestjs/common';
import { HealthService } from './health.service.js';
import { Public } from '../auth/auth.decorators.js';

@Controller('admin')
export class AdminController {
  // @Inject tường minh: tsx/vitest (esbuild) không emit decorator metadata nên DI theo type không chạy.
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  // RBAC-01 sẽ gắn @Can('admin.health'); DB-00 để mở cho smoke test.
  @Public()
  @Get('health')
  getHealth() {
    return this.health.check();
  }
}
