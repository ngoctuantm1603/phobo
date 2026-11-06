import { type Action, type Role } from '@phobo/permissions';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';
import { canNavigate } from './access';

export interface AuthMe {
  user: { id: string; email: string; displayName: string };
  organization: { id: string; name: string; slug: string };
  organizations: Array<{ id: string; name: string; role: string; slug: string }>;
  role: Role;
  mfa_enabled?: boolean;
  mfa_required?: boolean;
}

interface AuthContextValue {
  me: AuthMe | null;
  loading: boolean;
  refresh: () => Promise<void>;
  can: (action: Action) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<AuthMe | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const result = await api<AuthMe>('/auth/me');
      setMe(result);
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const value = useMemo<AuthContextValue>(
    () => ({
      me,
      loading,
      refresh,
      // Navigation uses role eligibility; resource-scoped grants are enforced by API per Page.
      can: (action) => Boolean(me && canNavigate(me.role, action)),
    }),
    [me, loading, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider is required');
  return value;
}
