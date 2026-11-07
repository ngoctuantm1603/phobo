import { Logger, Module } from '@nestjs/common';
import { createMetaAdapter } from '@phobo/meta-adapter';
import { AuditModule } from '../audit/audit.module.js';
import { getConfig } from '../config.js';
import { MetaController } from './meta.controller.js';
import { MetaService } from './meta.service.js';
import { MetaStateStore } from './meta-state.store.js';
import { META_ADAPTER } from './meta.tokens.js';
import { UnconfiguredMetaAdapter } from './unconfigured-meta.adapter.js';

@Module({
  imports: [AuditModule],
  controllers: [MetaController],
  providers: [
    MetaService,
    MetaStateStore,
    {
      provide: META_ADAPTER,
      useFactory: () => {
        const cfg = getConfig();
        if (!cfg.META_APP_ID || !cfg.META_APP_SECRET) {
          new Logger('MetaModule').warn(
            'META_NOT_CONFIGURED: Meta API calls disabled until app credentials are set',
          );
          return new UnconfiguredMetaAdapter();
        }
        return createMetaAdapter({
          META_APP_ID: cfg.META_APP_ID,
          META_APP_SECRET: cfg.META_APP_SECRET,
          META_GRAPH_VERSION: cfg.META_GRAPH_VERSION,
        });
      },
    },
  ],
  exports: [META_ADAPTER],
})
export class MetaModule {}
