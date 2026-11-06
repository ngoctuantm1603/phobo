import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { requireCsrf } from '../meta/MetaConnectionsScreen';
import { browserTimezone } from '../../lib/format';
import {
  PublicationsScreen,
  attemptErrorCode,
  FrozenPublicationPayload,
  publicationStatusFilterFromSearch,
  type PublicationRow,
} from './PublicationsScreen';

vi.mock('../../lib/api', () => ({ apiFetch: vi.fn() }));
vi.mock('../../lib/auth', () => ({ useAuth: vi.fn() }));
vi.mock('../meta/MetaConnectionsScreen', () => ({ requireCsrf: vi.fn() }));

const mockedApiFetch = vi.mocked(apiFetch);
const mockedUseAuth = vi.mocked(useAuth);
const mockedRequireCsrf = vi.mocked(requireCsrf);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function currentWeekIso(): string {
  const value = new Date();
  value.setHours(10, 0, 0, 0);
  return value.toISOString();
}

function publication(status = 'scheduled'): PublicationRow {
  return {
    id: 'pub-1',
    status,
    facebookPageId: 'page-1',
    contentItemId: 'content-1',
    campaignId: null,
    scheduledAt: currentWeekIso(),
    publishedAt: null,
    providerPermalink: null,
    generation: 1,
    needsReviewReason: status === 'needs_review' ? 'Không xác định được kết quả Meta' : null,
    attempts: [],
    seedComments: [],
  };
}

function setupApi(detail: PublicationRow, organizationResponse = json({ timezone: 'Asia/Tokyo' })) {
  mockedApiFetch.mockImplementation(async (input) => {
    const url = String(input);
    if (url === '/api/v1/pages') return json({ data: [{ id: 'page-1', name: 'Page Hà Nội' }] });
    if (url === '/api/v1/campaigns?limit=200')
      return json({ data: [{ id: 'campaign-1', name: 'Black Friday' }] });
    if (url === '/api/v1/content?status=approved')
      return json({
        data: [{ id: 'content-1', title: 'Bài đã duyệt', contentType: 'photo', status: 'approved' }],
      });
    if (url === '/api/v1/media?status=ready')
      return json({ data: [{ id: 'media-1', original_name: 'hero.jpg', size_bytes: '2048' }] });
    if (url === '/api/v1/org') return organizationResponse;
    if (url.includes('/api/v1/publications?')) return json({ data: [detail], next_cursor: null });
    if (url === '/api/v1/publications/pub-1') return json({ data: detail });
    if (url.startsWith('/api/v1/publications/pub-1/')) return json({ data: detail });
    throw new Error(`Unexpected API call: ${url}`);
  });
}

async function openDetail() {
  const card = await screen.findByRole('button', { name: /Page: Page Hà Nội/ });
  fireEvent.click(card);
  await screen.findByText('Chi tiết publication');
}

beforeEach(() => {
  mockedUseAuth.mockReturnValue({
    me: null,
    loading: false,
    refresh: vi.fn(),
    can: () => true,
  });
  mockedRequireCsrf.mockReturnValue('csrf-test');
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: vi.fn(() => '11111111-1111-4111-8111-111111111111'),
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.pushState({}, '', '/');
});

describe('WEB-02 publication actions', () => {
  it('Cancel gọi đúng endpoint POST', async () => {
    setupApi(publication('scheduled'));
    render(<PublicationsScreen />);
    await openDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(mockedApiFetch).not.toHaveBeenCalledWith(
      '/api/v1/publications/pub-1/cancel',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(screen.getByRole('alertdialog', { name: 'Xác nhận hủy publication' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    await waitFor(() =>
      expect(mockedApiFetch).toHaveBeenCalledWith(
        '/api/v1/publications/pub-1/cancel',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
  });

  it('Retry anyway chỉ gọi endpoint sau khi nhập RETRY', async () => {
    setupApi(publication('needs_review'));
    render(<PublicationsScreen />);
    await openDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Retry anyway' }));
    const confirm = screen.getByRole('button', { name: 'Tôi hiểu, vẫn đăng lại' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Nhập RETRY xác nhận đăng lại'), { target: { value: 'RETRY' } });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockedApiFetch).toHaveBeenCalledWith(
        '/api/v1/publications/pub-1/retry-anyway',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
  });

  it('rút mã lỗi Meta từ response summary', () => {
    expect(attemptErrorCode({ provider_error_code: 190 })).toBe('190');
    expect(attemptErrorCode({ code: 'PERMISSION' })).toBe('PERMISSION');
    expect(attemptErrorCode(null)).toBeNull();
  });

  it('render frozen payload gồm body, link, media và seed comment', () => {
    render(
      <FrozenPublicationPayload
        payload={{
          content_type: 'photo',
          body: 'Nội dung đã đóng băng',
          link: 'https://example.com',
          media: [{ media_id: 'media-1' }],
          seed_comments: ['Bình luận đầu'],
        }}
        mediaById={{
          'media-1': {
            id: 'media-1',
            kind: 'image',
            original_name: 'hero.jpg',
            mime: 'image/jpeg',
            size_bytes: '2048',
            width: 1200,
            height: 630,
            duration_ms: null,
            status: 'ready',
            has_thumbnail: true,
            created_at: '2026-11-06T00:00:00.000Z',
          },
        }}
      />,
    );
    expect(screen.getByText('Nội dung đã đóng băng')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://example.com' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'hero.jpg' }).getAttribute('src')).toContain(
      '/media/media-1/thumbnail',
    );
    expect(screen.getByText('hero.jpg')).toBeTruthy();
    expect(screen.getByText('2.0 KB')).toBeTruthy();
    expect(screen.queryByText('media-1')).toBeNull();
    expect(screen.getByTitle('Media ID: media-1')).toBeTruthy();
    expect(screen.getByText('Bình luận đầu')).toBeTruthy();
  });

  it('dùng select tên cho lịch lẻ và bộ lọc thay vì UUID thô', async () => {
    setupApi(publication('scheduled'));
    render(<PublicationsScreen />);
    expect(await screen.findAllByRole('option', { name: 'Page Hà Nội' })).toHaveLength(2);
    expect(screen.getByRole('option', { name: 'Bài đã duyệt' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Black Friday' })).toBeTruthy();
    expect(screen.queryByPlaceholderText('Page ID')).toBeNull();
    expect(screen.queryByPlaceholderText('Campaign ID')).toBeNull();
  });

  it('lấy timezone mặc định từ organization', async () => {
    setupApi(publication('scheduled'));
    render(<PublicationsScreen />);
    await waitFor(() =>
      expect((screen.getByLabelText('Timezone') as HTMLInputElement).value).toBe('Asia/Tokyo'),
    );
  });

  it('fallback timezone trình duyệt khi organization lỗi', async () => {
    setupApi(publication('scheduled'), new Response('{}', { status: 500 }));
    render(<PublicationsScreen />);
    await waitFor(() =>
      expect((screen.getByLabelText('Timezone') as HTMLInputElement).value).toBe(browserTimezone()),
    );
    expect(screen.getByText(/Lấy theo múi giờ trình duyệt:/)).toBeTruthy();
  });

  it('parse deep link nhiều status và gọi API riêng cho từng status', async () => {
    window.history.pushState({}, '', '/publications?status=needs_review,failed_retryable');
    setupApi(publication('needs_review'));
    render(<PublicationsScreen />);

    expect(publicationStatusFilterFromSearch(window.location.search)).toBe('needs_review,failed_retryable');
    await waitFor(() => {
      const urls = mockedApiFetch.mock.calls.map(([input]) => String(input));
      expect(urls.some((url) => url.includes('status=needs_review'))).toBe(true);
      expect(urls.some((url) => url.includes('status=failed_retryable'))).toBe(true);
      expect(
        urls.filter((url) => url.includes('/api/v1/publications?')).every((url) => url.includes('limit=50')),
      ).toBe(true);
    });
    expect((screen.getByRole('option', { name: 'Cần xử lý' }) as HTMLOptionElement).selected).toBe(true);
    expect(screen.getByText('Cần xử lý: đang hiển thị tối đa 50 publication mỗi trạng thái.')).toBeTruthy();
  });
});
