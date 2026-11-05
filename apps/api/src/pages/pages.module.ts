import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { PagesController } from './pages.controller.js';
import { PagesService } from './pages.service.js';

@Module({ imports: [AuditModule], controllers: [PagesController], providers: [PagesService] })
export class PagesModule {}
