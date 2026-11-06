import { describe, expect, it } from 'vitest';
import { canNavigate, decideAccess } from './access';
import type { AuthMe } from './auth';

const asRole = (role: AuthMe['role'], mfa_required = false): AuthMe => ({
  role,
  mfa_required,
  user: { id: 'user', email: 'a@example.com', displayName: 'A' },
  organization: { id: 'org', name: 'TDH', slug: 'tdh' },
  organizations: [{ id: 'org', name: 'TDH', role, slug: 'tdh' }],
});

describe('WEB-01 RBAC role navigation + protected route', () => {
  it('Viewer đọc content/media/brand và không thấy admin', () => {
    expect(canNavigate('viewer', 'content.view')).toBe(true);
    expect(canNavigate('viewer', 'media.view')).toBe(true);
    expect(canNavigate('viewer', 'brand.view')).toBe(true);
    expect(canNavigate('viewer', 'admin.health')).toBe(false);
  });
  it('Operator có quyền xem publication nhưng không duyệt content', () => {
    expect(canNavigate('operator', 'publication.view')).toBe(true);
    expect(canNavigate('operator', 'content.approve')).toBe(false);
  });
  it('Manager và Editor xem được thành viên; Viewer không', () => {
    expect(canNavigate('manager', 'member.view')).toBe(true);
    expect(canNavigate('editor', 'member.view')).toBe(true);
    expect(canNavigate('viewer', 'member.view')).toBe(false);
  });
  it('Owner thấy phần quản trị', () => {
    expect(canNavigate('owner', 'admin.health')).toBe(true);
    expect(canNavigate('owner', 'notification.manage')).toBe(true);
  });
  it('đang tải auth không tự redirect', () => {
    expect(decideAccess(null, true, 'content.view')).toBe('loading');
  });
  it('chưa login → login', () => {
    expect(decideAccess(null, false, 'content.view')).toBe('login');
  });
  it('Owner chưa MFA → setup', () => {
    expect(decideAccess(asRole('owner', true), false, 'content.view')).toBe('mfa');
  });
  it('Viewer truy cập /admin → forbidden', () => {
    expect(decideAccess(asRole('viewer'), false, 'admin.health')).toBe('forbidden');
  });
  it('Viewer truy cập /content → allowed', () => {
    expect(decideAccess(asRole('viewer'), false, 'content.view')).toBe('allowed');
  });
});
