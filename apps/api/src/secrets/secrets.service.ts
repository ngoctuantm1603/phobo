import { Injectable } from '@nestjs/common';
import { AuditLogRepository } from '@phobo/database';
import { createSecretBox, type SecretBox, type TenantContext } from '@phobo/shared';
import { getConfig } from '../config.js';

export interface SecretRevealMeta {
  capability: string;
  resourceType: string;
  resourceId: string;
}

@Injectable()
export class SecretsService {
  private readonly box: SecretBox;

  constructor() {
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
    await new AuditLogRepository(ctx).append({
      actorUserId: ctx.userId,
      actorType: 'user',
      action: 'secret.reveal',
      targetType: meta.resourceType,
      targetId: meta.resourceId,
      payload: { capability: meta.capability, kid: result.kid },
    });
    return result.plain;
  }
}

export function resourceAad(meta: SecretRevealMeta): string {
  return `${meta.resourceType}:${meta.resourceId}:${meta.capability}`;
}
