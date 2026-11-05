import { Module } from '@nestjs/common';
import { OrgController } from './org.controller.js';
import { OrgService } from './org.service.js';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({ imports: [AuditModule, AuthModule], controllers: [OrgController], providers: [OrgService] })
export class OrgModule {}
