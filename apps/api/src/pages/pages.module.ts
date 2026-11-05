import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { MetaModule } from '../meta/meta.module.js';
import { PageGroupsController, PageTagsController } from './page-organize.controller.js';
import { PageManagementService } from './page-management.service.js';
import { PagesController } from './pages.controller.js';
import { PagesService } from './pages.service.js';

@Module({
  imports: [AuditModule, MetaModule],
  controllers: [PagesController, PageGroupsController, PageTagsController],
  providers: [PagesService, PageManagementService],
})
export class PagesModule {}
