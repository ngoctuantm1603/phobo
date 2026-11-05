import { Module } from '@nestjs/common';
import { createMetaAdapter } from '@phobo/meta-adapter';
import { FakeMetaAdapter } from '@phobo/meta-adapter/testing';
import { AuditModule } from '../audit/audit.module.js';
import { getConfig } from '../config.js';
import { MetaController } from './meta.controller.js';
import { MetaService } from './meta.service.js';
import { MetaStateStore } from './meta-state.store.js';
import { META_ADAPTER } from './meta.tokens.js';

@Module({
  imports: [AuditModule],
  controllers: [MetaController],
  providers: [
    MetaService,
    MetaStateStore,
    {
      provide: META_ADAPTER,
      useFactory: () => {
        if (process.env.NODE_ENV === 'test' || process.env.VITEST) return new FakeMetaAdapter();
        const cfg = getConfig();
        return createMetaAdapter({
          META_APP_ID: cfg.META_APP_ID,
          META_APP_SECRET: cfg.META_APP_SECRET,
        });
      },
    },
  ],
  exports: [META_ADAPTER],
})
export class MetaModule {}
