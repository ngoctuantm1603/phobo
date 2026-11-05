import { describe, expect, it } from 'vitest';
import { Reflector } from '@nestjs/core';
import { CsrfGuard } from './csrf.guard.js';

function context(method: string, cookie?: string, header?: string) {
  return {
    getHandler: () => function handler() {},
    getClass: () => class Test {},
    switchToHttp: () => ({
      getRequest: () => ({
        method,
        cookies: cookie ? { phobo_csrf: cookie } : {},
        headers: { 'x-csrf-token': header },
      }),
    }),
  } as never;
}

describe('CsrfGuard', () => {
  const guard = new CsrfGuard(new Reflector());
  it('GET không cần CSRF', () => expect(guard.canActivate(context('GET'))).toBe(true));
  it('POST đúng double-submit', () => expect(guard.canActivate(context('POST', 'abc', 'abc'))).toBe(true));
  it('POST thiếu/sai bị chặn', () => {
    expect(() => guard.canActivate(context('POST'))).toThrowError(/CSRF/);
    expect(() => guard.canActivate(context('POST', 'abc', 'xyz'))).toThrowError(/CSRF/);
  });
});
