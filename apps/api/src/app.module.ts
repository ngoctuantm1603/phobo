import { Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CampaignsModule } from './campaigns/campaigns.module.js';
import { ContentModule } from './content/content.module.js';
import { InsightsModule } from './insights/insights.module.js';
import { MediaModule } from './media/media.module.js';
import { MetaModule } from './meta/meta.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { OrgModule } from './org/org.module.js';
import { PagesModule } from './pages/pages.module.js';
import { PublicationsModule } from './publications/publications.module.js';
import { RbacModule } from './rbac/rbac.module.js';
import { SecretsModule } from './secrets/secrets.module.js';

@Module({
  imports: [
    SecretsModule,
    AuditModule,
    AuthModule,
    CampaignsModule,
    ContentModule,
    InsightsModule,
    RbacModule,
    OrgModule,
    PagesModule,
    MediaModule,
    MetaModule,
    PublicationsModule,
    NotificationsModule,
    AdminModule,
  ],
})
export class AppModule {}
