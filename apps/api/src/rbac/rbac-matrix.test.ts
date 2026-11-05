import { describe, expect, it } from 'vitest';
import { Actions, MATRIX, Roles, can, type PageGrantPermission } from '@phobo/permissions';

describe('RBAC matrix coverage', () => {
  it('mọi role/action có case đúng hoặc sai đúng MATRIX và grant', () => {
    for (const action of Actions) {
      const rule = MATRIX[action];
      for (const role of Roles) {
        const allowedRole = rule.roles.includes(role);
        if (!allowedRole) {
          expect(can({ role }, action, { pageId: 'p1' }), role + ':' + action).toBe(false);
          continue;
        }

        if (
          role === 'owner' ||
          role === 'admin' ||
          !rule.grant ||
          (role === 'manager' && action === 'insights.export')
        ) {
          expect(can({ role }, action, { pageId: 'p1' }), role + ':' + action).toBe(true);
          continue;
        }

        const grant = rule.grant as PageGrantPermission;
        const pageGrants = new Map([['p1', new Set<PageGrantPermission>([grant])]]);
        expect(can({ role, pageGrants }, action, { pageId: 'p1' }), role + ':' + action + ':grant').toBe(
          true,
        );
        expect(can({ role }, action, { pageId: 'p1' }), role + ':' + action + ':missing-grant').toBe(false);
      }
    }
  });
});
