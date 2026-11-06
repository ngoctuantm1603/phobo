import type { Action } from '@phobo/permissions';
import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { api } from '../../lib/api';
import { showToast } from '../../components/Toast';

const links: Array<{ to: string; label: string; action?: Action }> = [
  { to: '/', label: 'Tổng quan' },
  { to: '/pages', label: 'Pages', action: 'page.view' },
  { to: '/content', label: 'Nội dung', action: 'content.view' },
  { to: '/media', label: 'Media', action: 'media.view' },
  { to: '/campaigns', label: 'Chiến dịch', action: 'campaign.manage' },
  { to: '/publications', label: 'Lịch đăng', action: 'publication.view' },
  { to: '/insights', label: 'Insights', action: 'insights.view' },
  { to: '/notifications', label: 'Thông báo', action: 'notification.manage' },
  { to: '/org', label: 'Thành viên & Brand', action: 'brand.view' },
  { to: '/meta/connections', label: 'Kết nối Meta', action: 'meta.connect' },
  { to: '/admin', label: 'Quản trị', action: 'admin.health' },
  { to: '/audit', label: 'Nhật ký', action: 'audit.view' },
  { to: '/help', label: 'Trợ giúp' },
];

export function AppShell() {
  const { me, can, refresh } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  async function switchOrg(id: string) {
    try {
      await api('/auth/switch-org', { method: 'POST', body: JSON.stringify({ organizationId: id }) });
      await refresh();
      navigate('/');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không đổi được tổ chức', 'error');
    }
  }
  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      navigate('/login');
      await refresh();
    }
  }
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 lg:flex">
      <aside className="border-b bg-brand-900 p-4 text-white lg:min-h-screen lg:w-64 lg:shrink-0 lg:border-b-0 lg:p-5">
        <div className="flex items-center justify-between gap-4 lg:block">
          <div>
            <Link to="/" className="text-xl font-semibold tracking-tight">
              PhoBo
            </Link>
            <p className="text-xs text-slate-300 lg:mb-5">Bảng điều khiển TDH</p>
          </div>
          <button
            type="button"
            className="rounded border border-slate-600 px-3 py-2 text-sm lg:hidden"
            aria-expanded={menuOpen}
            aria-controls="main-navigation"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? 'Đóng menu' : 'Menu'}
          </button>
        </div>
        <nav
          id="main-navigation"
          aria-label="Điều hướng chính"
          className={`${menuOpen ? 'grid' : 'hidden'} mt-4 grid-cols-2 gap-1 sm:grid-cols-3 lg:mt-0 lg:grid lg:grid-cols-1`}
        >
          {links
            .filter((link) => !link.action || can(link.action))
            .map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                end={link.to === '/'}
                className={({ isActive }) =>
                  `rounded-lg px-3 py-2 text-sm transition-colors ${isActive ? 'bg-slate-700 font-semibold' : 'text-slate-200 hover:bg-slate-800'}`
                }
                onClick={() => setMenuOpen(false)}
              >
                {link.label}
              </NavLink>
            ))}
        </nav>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b bg-white px-5 py-3 shadow-sm">
          <div>
            <p className="font-semibold">{me?.organization?.name ?? 'Tổ chức'}</p>
            <p className="text-xs text-slate-500">{me?.role ?? 'Thành viên'}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {(me?.organizations?.length ?? 0) > 1 && (
              <select
                aria-label="Đổi tổ chức"
                className="rounded border px-2 py-2"
                value={me?.organization.id ?? ''}
                onChange={(e) => void switchOrg(e.target.value)}
              >
                {me?.organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
            )}
            <Link to="/auth/sessions" className="underline">
              Phiên đăng nhập
            </Link>
            <Link to="/auth/mfa/setup" className="underline">
              MFA
            </Link>
            <button className="rounded border px-3 py-2 hover:bg-slate-50" onClick={() => void logout()}>
              Đăng xuất
            </button>
          </div>
        </header>
        <div className="min-w-0">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
