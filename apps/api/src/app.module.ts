import { Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { MediaModule } from './media/media.module.js';
import { MetaModule } from './meta/meta.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { OrgModule } from './org/org.module.js';
import { PagesModule } from './pages/pages.module.js';
import { RbacModule } from './rbac/rbac.module.js';
import { SecretsModule } from './secrets/secrets.module.js';

@Module({
  imports: [
    SecretsModule,
    AuditModule,
    AuthModule,
    RbacModule,
    OrgModule,
    PagesModule,
    MediaModule,
    MetaModule,
    NotificationsModule,
    AdminModule,
  ],
})
export class AppModule {}
