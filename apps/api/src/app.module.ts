import { Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module.js';
import { AuthModule } from './auth/auth.module.js';
import { SecretsModule } from './secrets/secrets.module.js';

@Module({ imports: [SecretsModule, AuthModule, AdminModule] })
export class AppModule {}
