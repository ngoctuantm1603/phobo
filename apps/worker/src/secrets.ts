import { AuditLogSystemRepository } from '@phobo/database';
import { baseEnvSchema, createSecretBox, parseEnv, systemContext, type SecretBox } from '@phobo/shared';

export interface WorkerSecretMeta {
  organizationId: string;
  capability: string;
  resourceType: string;
  resourceId: string;
  aadField?: string;
}

export class WorkerSecrets {
  private readonly box: SecretBox;

  constructor(source: NodeJS.ProcessEnv = process.env) {
    const env = parseEnv(baseEnvSchema, source);
    const activeKid = env.PHOBO_MASTER_KEYS.keys().next().value as string | undefined;
    if (!activeKid) throw new Error('PHOBO_MASTER_KEYS không có active kid');
    this.box = createSecretBox(env.PHOBO_MASTER_KEYS, activeKid);
  }

  seal(plain: string, aad: string): string {
    return this.box.seal(plain, aad);
  }

  async reveal(sealed: string, meta: WorkerSecretMeta): Promise<string> {
    const aad = `${meta.resourceType}:${meta.resourceId}:${meta.aadField ?? meta.capability}`;
    const { plain, kid } = this.box.open(sealed, aad);
    await new AuditLogSystemRepository(systemContext('worker-secret-reveal')).append(meta.organizationId, {
      actorType: 'worker',
      action: 'secret.reveal',
      targetType: meta.resourceType,
      targetId: meta.resourceId,
      payload: { capability: meta.capability, kid },
    });
    return plain;
  }
}
