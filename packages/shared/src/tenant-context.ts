// TenantContext: tenant lấy từ session, không bao giờ từ request (ARCHITECTURE-v0.2 §1.4).
export interface TenantContext {
  readonly kind: 'tenant';
  readonly organizationId: string;
  readonly userId: string | null;
  readonly requestId?: string;
}

// SystemContext: job hệ thống (worker, scheduler) đi qua mọi tenant, phải nêu lý do để audit.
export interface SystemContext {
  readonly kind: 'system';
  readonly reason: string;
  readonly requestId?: string;
}

export type DbContext = TenantContext | SystemContext;

export function tenantContext(
  organizationId: string,
  userId: string | null,
  requestId?: string,
): TenantContext {
  if (!organizationId) throw new Error('TenantContext cần organizationId');
  return { kind: 'tenant', organizationId, userId, requestId };
}

export function systemContext(reason: string, requestId?: string): SystemContext {
  if (!reason) throw new Error('SystemContext cần reason');
  return { kind: 'system', reason, requestId };
}
