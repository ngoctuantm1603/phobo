import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { ContentModule } from '../content/content.module.js';
import { PublicationsController } from './publications.controller.js';
import { PublicationService } from './publications.service.js';

@Module({
  imports: [AuditModule, ContentModule],
  controllers: [PublicationsController],
  providers: [PublicationService],
  exports: [PublicationService],
})
export class PublicationsModule {}
