import type { FastifyReply } from 'fastify';

export function applyApiSecurityHeaders(reply: FastifyReply, secureCookie: boolean): void {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (secureCookie) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // No session-related JSON may be stored in intermediary or browser caches.
  reply.header('Cache-Control', 'no-store');
}
