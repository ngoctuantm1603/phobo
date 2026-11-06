import { MATRIX, type Action, type Role } from '@phobo/permissions';
import type { AuthMe } from './auth';

/**
 * Navigation checks role eligibility. Resource-scoped grants are checked on the API
 * for each Page, rather than hiding every Page menu from an otherwise eligible user.
 */
export function canNavigate(role: Role, action: Action): boolean {
  return MATRIX[action].roles.includes(role);
}

export type AccessDecision = 'loading' | 'login' | 'mfa' | 'forbidden' | 'allowed';

export function decideAccess(me: AuthMe | null, loading: boolean, action?: Action): AccessDecision {
  if (loading) return 'loading';
  if (!me) return 'login';
  if (me.mfa_required) return 'mfa';
  if (action && !canNavigate(me.role, action)) return 'forbidden';
  return 'allowed';
}
