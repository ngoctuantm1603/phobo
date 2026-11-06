import { describe, expect, it } from 'vitest';
import { can } from './index.js';

const grants = new Map([['p1', new Set(['view', 'publish'] as const)]]);

describe('can()', () => {
  it('owner/admin làm được mọi thứ không cần grant', () => {
    expect(can({ role: 'owner' }, 'publication.schedule', { pageId: 'p9' })).toBe(true);
    expect(can({ role: 'admin' }, 'audit.view')).toBe(true);
  });
  it('viewer chỉ xem page được cấp', () => {
    expect(can({ role: 'viewer', pageGrants: grants }, 'page.view', { pageId: 'p1' })).toBe(true);
    expect(can({ role: 'viewer', pageGrants: grants }, 'page.view', { pageId: 'p2' })).toBe(false);
    expect(can({ role: 'viewer', pageGrants: grants }, 'content.create')).toBe(false);
  });
  it('operator đăng được page có grant publish, không approve', () => {
    expect(can({ role: 'operator', pageGrants: grants }, 'publication.schedule', { pageId: 'p1' })).toBe(
      true,
    );
    expect(can({ role: 'operator', pageGrants: grants }, 'content.approve', { pageId: 'p1' })).toBe(false);
  });
  it('manager export mặc định; editor export cần grant analytics', () => {
    expect(can({ role: 'manager' }, 'insights.export')).toBe(true);
    expect(can({ role: 'editor', pageGrants: grants }, 'insights.export', { pageId: 'p1' })).toBe(false);
  });
  it('manager cấp grant chỉ ở page mình có approve', () => {
    const g = new Map([['p1', new Set(['approve'] as const)]]);
    expect(can({ role: 'manager', pageGrants: g }, 'page.grant.manage', { pageId: 'p1' })).toBe(true);
    expect(can({ role: 'manager', pageGrants: g }, 'page.grant.manage', { pageId: 'p2' })).toBe(false);
  });
  it('quyền đọc brand, content, media cho mọi role không cần page grant', () => {
    for (const role of ['owner', 'admin', 'manager', 'editor', 'operator', 'viewer'] as const) {
      for (const action of ['brand.view', 'content.view', 'media.view'] as const) {
        expect(can({ role }, action)).toBe(true);
      }
    }
  });
  it('member.view chỉ cho owner, admin, manager và editor', () => {
    for (const role of ['owner', 'admin', 'manager', 'editor'] as const) {
      expect(can({ role }, 'member.view')).toBe(true);
    }
    for (const role of ['operator', 'viewer'] as const) {
      expect(can({ role }, 'member.view')).toBe(false);
    }
  });
});
