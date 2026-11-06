import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Roles, type Role } from '@phobo/permissions';
import { useAuth, type AuthMe } from '../../lib/auth';
import { canNavigate } from '../../lib/access';
import { AppShell } from './AppShell';

vi.mock('../../lib/auth', () => ({ useAuth: vi.fn() }));

function show(role: Role) {
  const me: AuthMe = {
    role,
    user: { id: 'u', email: 'a@example.com', displayName: 'A' },
    organization: { id: 'o', name: 'Tổ chức TDH', slug: 'tdh' },
    organizations: [{ id: 'o', name: 'Tổ chức TDH', slug: 'tdh', role }],
  };
  vi.mocked(useAuth).mockReturnValue({
    me,
    loading: false,
    can: (action) => canNavigate(role, action),
    refresh: vi.fn(),
  });
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<span>Nội dung trang chính</span>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('sidebar theo vai trò', () => {
  it('Viewer thấy Pages, Nội dung, Media; không thấy Quản trị, Thông báo', () => {
    show('viewer');
    expect(screen.getByRole('link', { name: 'Pages' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Nội dung' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Media' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Quản trị' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Thông báo' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Trợ giúp' })).toBeTruthy();
  });

  it('Operator thấy Lịch đăng nhưng không thấy Chiến dịch', () => {
    show('operator');
    expect(screen.getByRole('link', { name: 'Lịch đăng' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Chiến dịch' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Trợ giúp' })).toBeTruthy();
  });

  it('Owner thấy đầy đủ Quản trị, Nhật ký, Kết nối Meta', () => {
    show('owner');
    expect(screen.getByRole('link', { name: 'Quản trị' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Nhật ký' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Kết nối Meta' })).toBeTruthy();
    expect(screen.getByText('Tổ chức TDH')).toBeTruthy();
  });

  it('Trợ giúp hiện với đủ 6 vai trò', () => {
    for (const role of Roles) {
      cleanup();
      show(role);
      expect(screen.getByRole('link', { name: 'Trợ giúp' })).toBeTruthy();
    }
  });

  it('menu nhỏ gọn có thể mở và đóng trên màn hình hẹp', () => {
    show('owner');
    const menuButton = screen.getByRole('button', { name: 'Menu' });
    expect(menuButton.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(menuButton);
    expect(screen.getByRole('button', { name: 'Đóng menu' }).getAttribute('aria-expanded')).toBe('true');
  });
});
