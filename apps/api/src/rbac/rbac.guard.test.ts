import { describe, expect, it } from 'vitest';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { RbacGuard, resolvePageId } from './rbac.guard.js';
import { CAN_ROUTE } from './rbac.constants.js';

function contextFor(metadata: object, request: object): ExecutionContext {
  const handler = function handler() {};
  class Controller {}
  Reflect.defineMetadata(CAN_ROUTE, metadata, handler);
  return {
    getHandler: () => handler,
    getClass: () => Controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('RbacGuard', () => {
  it('grant-scoped action thiếu pageId fail-closed cho non-owner/admin', async () => {
    const guard = new RbacGuard(new Reflector());
    const context = contextFor(
      { action: 'page.view', pageParam: 'id' },
      {
        actor: { userId: 'u', membershipId: 'm', role: 'manager' },
        tenantContext: { kind: 'tenant', organizationId: 'o', actorUserId: 'u' },
        params: {},
      },
    );
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 403,
      details: { action: 'page.view' },
    });
  });

  it('collection grant route cho role hợp lệ đi tiếp để service filter', async () => {
    const guard = new RbacGuard(new Reflector());
    const context = contextFor(
      { action: 'page.view', collection: true },
      {
        actor: { userId: 'u', membershipId: 'm', role: 'viewer' },
        tenantContext: { kind: 'tenant', organizationId: 'o', actorUserId: 'u' },
      },
    );
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('resolve page id từ params và body path', () => {
    expect(resolvePageId({ params: { id: 'p1' } } as never, 'id')).toBe('p1');
    expect(resolvePageId({ body: { facebook_page_id: 'p2' } } as never, 'body.facebook_page_id')).toBe('p2');
  });
});
