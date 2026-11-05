import { Inject, Injectable } from '@nestjs/common';
import { createSecretBox, type SecretBox, type TenantContext } from '@phobo/shared';
import { AuditService } from '../audit/audit.service.js';
import { getConfig } from '../config.js';

export interface SecretRevealMeta {
  capability: string;
  resourceType: string;
  resourceId: string;
  aadField?: string;
}

@Injectable()
export class SecretsService {
  private readonly box: SecretBox;

  constructor(@Inject(AuditService) private readonly audit: AuditService) {
    const keys = getConfig().PHOBO_MASTER_KEYS;
    const activeKid = keys.keys().next().value as string | undefined;
    if (!activeKid) throw new Error('PHOBO_MASTER_KEYS không có active kid');
    this.box = createSecretBox(keys, activeKid);
  }

  seal(plain: string, aad: string): string {
    return this.box.seal(plain, aad);
  }

  open(sealed: string, aad: string): { plain: string; kid: string } {
    return this.box.open(sealed, aad);
  }

  needsRotation(sealed: string): boolean {
    return this.box.needsRotation(sealed);
  }

  async reveal(ctx: TenantContext, sealed: string, meta: SecretRevealMeta): Promise<string> {
    const aad = resourceAad(meta);
    const result = this.box.open(sealed, aad);
    await this.audit.record(ctx, 'secret.reveal', {
      targetId: meta.resourceId,
      payload: { capability: meta.capability, resource: meta.resourceType },
    });
    return result.plain;
  }
}

export function resourceAad(meta: SecretRevealMeta): string {
  return meta.resourceType + ':' + meta.resourceId + ':' + (meta.aadField ?? meta.capability);
}
