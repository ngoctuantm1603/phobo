import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../lib/api';
import type { Health } from '../../lib/models';
import { AdminScreen, diskHealthValue } from './AdminScreen';

vi.mock('../../lib/api', () => ({ apiFetch: vi.fn() }));

const mockedApiFetch = vi.mocked(apiFetch);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function healthWithUnavailableMedia(): Health {
  return {
    status: 'degraded',
    db: { ok: true, latencyMs: 2 },
    redis: { ok: true, latencyMs: 1 },
    worker: { instances: [], missing: false },
    outbox: { pending: 0, oldestPendingAgeSec: null, claimedStale: 0 },
    deliveries: { pending: 0, failed: 0 },
    disk: {
      mediaPath: 'Z:/missing/media',
      freeBytes: 0,
      freePct: 0,
      error: 'MEDIA_PATH_UNAVAILABLE',
    } as Health['disk'],
    version: 'test',
    time: '2026-11-06T10:00:00.000Z',
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WEB-03 admin health UX', () => {
  it('hiện lỗi MEDIA_PATH rõ ràng thay vì 0%', async () => {
    const health = healthWithUnavailableMedia();
    mockedApiFetch
      .mockResolvedValueOnce(json(health))
      .mockResolvedValueOnce(json({ data: [] }))
      .mockResolvedValueOnce(json({ data: [] }))
      .mockResolvedValueOnce(json({ data: [], outbox: { pending: 0, stale: 0 } }));

    render(<AdminScreen />);

    expect(await screen.findByText('Không đọc được thư mục media (MEDIA_PATH)')).toBeTruthy();
    expect(diskHealthValue(health)).toBe('Không đọc được thư mục media (MEDIA_PATH)');
    expect(screen.queryByText('0.0% · 0 B')).toBeNull();
  });

  it('lỗi mạng có ErrorState và Thử lại', async () => {
    mockedApiFetch.mockRejectedValueOnce(new Error('network'));
    render(<AdminScreen />);

    expect((await screen.findByRole('alert')).textContent).toContain('Không thể kết nối');
    expect(mockedApiFetch).toHaveBeenCalledTimes(4);
    mockedApiFetch
      .mockResolvedValueOnce(json(healthWithUnavailableMedia()))
      .mockResolvedValueOnce(json({ data: [] }))
      .mockResolvedValueOnce(json({ data: [] }))
      .mockResolvedValueOnce(json({ data: [], outbox: { pending: 0, stale: 0 } }));

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(mockedApiFetch).toHaveBeenCalledTimes(8));
  });

  it('lỗi 5xx có ErrorState và nút Thử lại', async () => {
    mockedApiFetch
      .mockResolvedValueOnce(json({ error: { code: 'INTERNAL' } }, 500))
      .mockResolvedValueOnce(json({ data: [] }))
      .mockResolvedValueOnce(json({ data: [] }))
      .mockResolvedValueOnce(json({ data: [], outbox: { pending: 0, stale: 0 } }));

    render(<AdminScreen />);

    expect((await screen.findByRole('alert')).textContent).toContain('Không tải được dữ liệu quản trị');
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
  });
});
