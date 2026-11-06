import { generateCsrfToken, generateSessionToken, hashSessionToken } from '@phobo/auth';
import type { SessionSystemRepository } from '@phobo/database';
import { getConfig } from '../config.js';

export interface AuthCookies {
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
}

export interface SessionRequestMeta {
  ip: string;
  userAgent: string | null;
}

export async function createAuthSession(
  sessions: SessionSystemRepository,
  userId: string,
  organizationId: string,
  meta: SessionRequestMeta,
  mfaVerified = false,
): Promise<AuthCookies> {
  const cfg = getConfig();
  const sessionToken = generateSessionToken();
  const csrfToken = generateCsrfToken();
  const expiresAt = new Date(Date.now() + cfg.SESSION_TTL_HOURS * 60 * 60_000);
  await sessions.create({
    userId,
    organizationId,
    tokenHash: hashSessionToken(sessionToken),
    ip: meta.ip,
    userAgent: meta.userAgent,
    expiresAt,
    mfaVerifiedAt: mfaVerified ? new Date() : null,
  });
  return { sessionToken, csrfToken, expiresAt };
}
