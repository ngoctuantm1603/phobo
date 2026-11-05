import type { TenantContext } from '@phobo/shared';
import type { Role } from '@phobo/permissions';

export interface RequestActor {
  userId: string;
  role: Role;
}

export interface AuthenticatedSession {
  id: string;
  userId: string;
  organizationId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenantContext?: TenantContext;
    actor?: RequestActor;
    authSession?: AuthenticatedSession;
  }
}
