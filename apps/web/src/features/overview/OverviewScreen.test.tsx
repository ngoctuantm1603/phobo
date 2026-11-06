import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import OverviewScreen from './OverviewScreen';

vi.mock('../../lib/api', () => ({ api: vi.fn() }));
vi.mock('../../lib/auth', () => ({ useAuth: vi.fn() }));

const mockedApi = vi.mocked(api);
const mockedUseAuth = vi.mocked(useAuth);

beforeEach(() => {
  mockedUseAuth.mockReturnValue({
    me: {
      user: { id: 'user-1', email: 'owner@example.test', displayName: 'Owner' },
      organization: { id: 'org-1', name: 'TDH', slug: 'tdh' },
      organizations: [],
      role: 'owner',
    },
    loading: false,
    refresh: vi.fn(),
    can: (action) => action === 'meta.connect',
  });

  mockedApi.mockImplementation((async (path: string) => {
    if (path.startsWith('/pages')) return { data: [{ id: 'page-1', status: 'active' }] };
    if (path.startsWith('/publications'))
      return {
        data: [
          { id: 'pub-1', status: 'needs_review' },
          { id: 'pub-2', status: 'failed_retryable' },
          { id: 'pub-3', status: 'published' },
        ],
      };
    if (path === '/meta/connections') return { data: [{ id: 'meta-1', status: 'needs_reconnect' }] };
    throw new Error(`Unexpected API path: ${path}`);
  }) as typeof api);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WEB-03 overview navigation', () => {
  it('link metric đi đúng bộ lọc và cảnh báo connection cần kết nối lại', async () => {
    render(
      <MemoryRouter>
        <OverviewScreen />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByRole('link', { name: /Pages hoạt động/ })).toBeTruthy());
    expect(screen.getByRole('link', { name: /Pages hoạt động/ }).getAttribute('href')).toBe('/pages');
    expect(screen.getByRole('link', { name: /Cần xử lý/ }).getAttribute('href')).toBe(
      '/publications?status=needs_review,failed_retryable',
    );
    expect(screen.getByRole('link', { name: /Có kết nối Meta cần xác thực lại/ }).getAttribute('href')).toBe(
      '/meta/connections',
    );
    expect(screen.getByRole('link', { name: /Cần xử lý/ }).textContent).toContain('2');
  });
});
