import { Global, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { SecretsService } from './secrets.service.js';

@Global()
@Module({ imports: [AuditModule], providers: [SecretsService], exports: [SecretsService] })
export class SecretsModule {}
