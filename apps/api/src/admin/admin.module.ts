import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';
import { HealthService } from './health.service.js';
import { HeartbeatMonitorService } from './heartbeat-monitor.service.js';
import { VersionController } from './version.controller.js';

@Module({
  imports: [AuditModule],
  controllers: [AdminController, VersionController],
  providers: [AdminService, HealthService, HeartbeatMonitorService],
})
export class AdminModule {}
