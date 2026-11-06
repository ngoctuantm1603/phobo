import type { TenantContext } from '@phobo/shared';
import type { PageGrantPermission, Role } from '@phobo/permissions';

export interface RequestActor {
  userId: string;
  membershipId: string;
  role: Role;
  mfaEnabled: boolean;
  pageGrants?: ReadonlyMap<string, ReadonlySet<PageGrantPermission>>;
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
