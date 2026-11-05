import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { MediaController } from './media.controller.js';
import { MediaService } from './media.service.js';

@Module({
  imports: [AuditModule],
  controllers: [MediaController],
  providers: [MediaService],
})
export class MediaModule {}
