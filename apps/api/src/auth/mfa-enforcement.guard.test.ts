import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCodes } from '@phobo/shared';
import { MFA_EXEMPT_ROUTE, PUBLIC_ROUTE } from './auth.constants.js';
import { MfaEnforcementGuard } from './mfa-enforcement.guard.js';

const mocks = vi.hoisted(() => ({ enforce: true }));
vi.mock('../config.js', () => ({ getConfig: () => ({ MFA_ENFORCE: mocks.enforce }) }));

function context(
  actor: { role: 'owner' | 'admin' | 'manager'; mfaEnabled: boolean } | undefined,
): ExecutionContext {
  const handler = () => undefined;
  const klass = class TestController {};
  return {
    getHandler: () => handler,
    getClass: () => klass,
    switchToHttp: () => ({ getRequest: () => ({ actor }) }),
  } as unknown as ExecutionContext;
}

describe('MfaEnforcementGuard', () => {
  afterEach(() => {
    mocks.enforce = true;
  });

  it('chặn owner chưa bật MFA', () => {
    const reflector = new Reflector();
    const guard = new MfaEnforcementGuard(reflector);
    expect(() => guard.canActivate(context({ role: 'owner', mfaEnabled: false }))).toThrowError(
      expect.objectContaining({ code: ErrorCodes.MFA_REQUIRED, status: 403 }),
    );
  });

  it('không ép manager hoặc owner đã bật MFA', () => {
    const guard = new MfaEnforcementGuard(new Reflector());
    expect(guard.canActivate(context({ role: 'manager', mfaEnabled: false }))).toBe(true);
    expect(guard.canActivate(context({ role: 'owner', mfaEnabled: true }))).toBe(true);
  });

  it('honor @MfaExempt và @Public', () => {
    const reflector = {
      getAllAndOverride: vi.fn((key: string) => key === MFA_EXEMPT_ROUTE),
    } as unknown as Reflector;
    expect(
      new MfaEnforcementGuard(reflector).canActivate(context({ role: 'admin', mfaEnabled: false })),
    ).toBe(true);

    const publicReflector = {
      getAllAndOverride: vi.fn((key: string) => key === PUBLIC_ROUTE),
    } as unknown as Reflector;
    expect(new MfaEnforcementGuard(publicReflector).canActivate(context(undefined))).toBe(true);
  });

  it('cho phép tắt enforcement chỉ khi config test đã parse false', () => {
    mocks.enforce = false;
    expect(
      new MfaEnforcementGuard(new Reflector()).canActivate(context({ role: 'owner', mfaEnabled: false })),
    ).toBe(true);
  });
});
