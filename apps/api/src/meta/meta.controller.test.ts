import { describe, expect, it } from 'vitest';
import { callbackLocation } from './meta.controller.js';

describe('SMOKE-FIX-01 OAuth callback target', () => {
  it('redirects to WEB_PUBLIC_URL when configured', () => {
    expect(callbackLocation('connected', 'abc', 'http://localhost:5173')).toBe(
      'http://localhost:5173/meta/connections?connected=abc',
    );
    expect(callbackLocation('error', 'permission denied', 'https://example.test')).toBe(
      'https://example.test/meta/connections?error=permission%20denied',
    );
  });

  it('preserves relative same-origin fallback', () => {
    expect(callbackLocation('connected', 'abc')).toBe('/meta/connections?connected=abc');
    expect(callbackLocation('error', 'invalid_state')).toBe('/meta/connections?error=invalid_state');
  });
});
