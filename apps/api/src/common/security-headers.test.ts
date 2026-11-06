import { describe, expect, it } from 'vitest';
import { applyApiSecurityHeaders } from './security-headers.js';

describe('API security headers', () => {
  it.each([false, true])('sets headers and enables HSTS only when cookie secure is %s', (secure) => {
    const headers = new Map<string, string>();
    const reply = {
      header: (key: string, value: string) => {
        headers.set(key, value);
      },
    };
    applyApiSecurityHeaders(reply as never, secure);
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('X-Frame-Options')).toBe('DENY');
    expect(headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(headers.get('Cache-Control')).toBe('no-store');
    expect(headers.get('Permissions-Policy')).toContain('camera=()');
    expect(headers.has('Strict-Transport-Security')).toBe(secure);
  });
});
