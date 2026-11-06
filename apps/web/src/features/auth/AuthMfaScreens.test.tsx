import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthSessionsScreen } from './AuthMfaScreens';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = 'phobo_csrf=; Max-Age=0';
});

describe('auth sessions', () => {
  it('xác nhận trước khi thu hồi phiên', async () => {
    document.cookie = 'phobo_csrf=test';
    const session = {
      id: 'session-1',
      ip: '127.0.0.1',
      userAgent: 'Chrome test',
      createdAt: '2026-11-06T09:00:00.000Z',
      lastSeenAt: '2026-11-06T10:00:00.000Z',
      expiresAt: '2026-12-06T10:00:00.000Z',
      mfaVerifiedAt: '2026-11-06T09:00:00.000Z',
    };
    let revoked = false;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        revoked = true;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(revoked ? [] : [session]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AuthSessionsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Thu hồi' }));
    expect(screen.getByRole('alertdialog', { name: 'Thu hồi phiên đăng nhập?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true),
    );
  });

  it('đổi mật khẩu và báo số phiên khác đã thu hồi', async () => {
    document.cookie = 'phobo_csrf=test';
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ password_changed: true, revoked_sessions: 2 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AuthSessionsScreen />);
    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: 'old-passphrase' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'new-passphrase-123' } });
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), {
      target: { value: 'new-passphrase-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đổi mật khẩu' }));

    await waitFor(() => expect(screen.getByText('Đã đổi mật khẩu và thu hồi 2 phiên khác.')).toBeTruthy());
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(String(call?.[0])).toContain('/api/v1/auth/password/change');
    expect(call?.[1]?.body).toBe(
      JSON.stringify({ currentPassword: 'old-passphrase', nextPassword: 'new-passphrase-123' }),
    );
    expect(new Headers(call?.[1]?.headers).get('x-csrf-token')).toBe('test');
  });
});
