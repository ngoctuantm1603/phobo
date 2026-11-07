import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetaConnectionsScreen } from './MetaConnectionsScreen';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = 'phobo_csrf=; Max-Age=0';
});

describe('meta connection revoke', () => {
  it('hiện runbook thay cho lỗi thô khi Meta adapter chưa cấu hình', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/meta/connect/start')) {
        return new Response(
          JSON.stringify({ error: { code: 'META_UNAVAILABLE', message: 'META_NOT_CONFIGURED' } }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MetaConnectionsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Kết nối Meta' }));

    expect(await screen.findByText('Meta chưa được cấu hình cho môi trường này.')).toBeTruthy();
    const guide = screen.getByRole('link', { name: 'Mở hướng dẫn cấu hình Meta App' });
    expect(guide.getAttribute('href')).toMatch(/^data:text\/markdown;charset=utf-8,/);
    expect(guide.getAttribute('download')).toBe('META-APP-SETUP.md');
    expect(screen.queryByText('META_NOT_CONFIGURED')).toBeNull();
  });

  it('dùng ConfirmDialog trước khi thu hồi', async () => {
    document.cookie = 'phobo_csrf=test';
    const connection = {
      id: 'conn-1',
      status: 'active',
      providerUserId: 'meta-user',
      tokenExpiresAt: '2026-11-07T10:00:00.000Z',
    };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return new Response(JSON.stringify({ data: { id: 'conn-1' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ data: [connection] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MetaConnectionsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Thu hồi' }));
    expect(screen.getByRole('alertdialog', { name: 'Thu hồi kết nối Meta?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true),
    );
  });
});
