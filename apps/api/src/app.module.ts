import { Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module.js';
import { AuthModule } from './auth/auth.module.js';
import { OrgModule } from './org/org.module.js';

@Module({ imports: [AuthModule, OrgModule, AdminModule] })
export class AppModule {}
