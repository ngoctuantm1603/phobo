import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { ContentController } from './content.controller.js';
import { ContentService } from './content.service.js';
import { CaptionService } from './caption.service.js';

@Module({
  imports: [AuditModule],
  controllers: [ContentController],
  providers: [ContentService, CaptionService],
  exports: [ContentService],
})
export class ContentModule {}
