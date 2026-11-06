import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaScreen } from './MediaScreen';

const row = {
  id: 'media-1',
  kind: 'image',
  original_name: 'E2E-photo.png',
  mime: 'image/png',
  size_bytes: '1024',
  width: 64,
  height: 64,
  duration_ms: null,
  status: 'ready',
  has_thumbnail: false,
  created_at: '2026-11-06T10:00:00.000Z',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = 'phobo_csrf=; Max-Age=0';
});

describe('media screen destructive actions', () => {
  it('xác nhận trước khi xóa và giải thích MEDIA_IN_USE', async () => {
    document.cookie = 'phobo_csrf=test';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'DELETE') {
        return new Response(JSON.stringify({ error: { code: 'MEDIA_IN_USE', message: 'in use' } }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/media')) {
        return new Response(JSON.stringify({ data: [row], next_cursor: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<MediaScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Xóa' }));
    expect(screen.getByRole('alertdialog', { name: 'Xóa media?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));

    await waitFor(() =>
      expect(screen.getByText('Media đang được sử dụng trong nội dung nên chưa thể xóa.')).toBeTruthy(),
    );
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true);
  });
});
