import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { HealthService } from './health.service.js';

@Module({ controllers: [AdminController], providers: [HealthService] })
export class AdminModule {}
