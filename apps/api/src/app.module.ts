import { Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module.js';
import { AuthModule } from './auth/auth.module.js';

@Module({ imports: [AuthModule, AdminModule] })
export class AppModule {}
