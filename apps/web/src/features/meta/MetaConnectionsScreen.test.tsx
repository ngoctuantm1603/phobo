import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetaConnectionsScreen } from './MetaConnectionsScreen';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = 'phobo_csrf=; Max-Age=0';
});

describe('meta connection revoke', () => {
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
