export interface Health {
  status: 'ok' | 'degraded' | 'down';
  db: { ok: boolean; latencyMs: number };
  redis: { ok: boolean | null; latencyMs: number };
  worker: {
    instances: Array<{ workerId: string; lastSeenAt: string; version: string; ageSec: number }>;
    missing: boolean;
  };
  outbox: { pending: number; oldestPendingAgeSec: number | null; claimedStale: number };
  deliveries: { pending: number; failed: number };
  disk: { mediaPath: string; freeBytes: number; freePct: number };
  version: string;
  time: string;
}

export interface AuthMeResponse {
  user: { id: string; email: string; displayName: string };
  organization: { id: string; name: string; slug: string };
  role: string;
  organizations: Array<{ id: string; name: string; slug: string; role: string }>;
  mfa_enabled?: boolean;
  mfa_required?: boolean;
}
