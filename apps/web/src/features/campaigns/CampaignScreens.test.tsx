import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../lib/api';
import { browserTimezone } from '../../lib/format';
import {
  CampaignCreateScreen,
  CampaignGrowthCard,
  CampaignPreviewTable,
  CampaignProgressBadges,
  CampaignWizardNav,
  campaignPreviewRendered,
  campaignPreviewRowHasConflict,
  campaignSettingsFromForm,
  campaignWizardStepFromSearch,
  normalizeCampaignGrowth,
  normalizeCampaignSourceSuggestions,
  moveCampaignContent,
  type CampaignPreviewRow,
  type CampaignWarning,
} from './CampaignScreens';

vi.mock('../../lib/api', () => ({ apiFetch: vi.fn() }));

const mockedApiFetch = vi.mocked(apiFetch);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

const previewRow: CampaignPreviewRow = {
  pageId: 'page-1',
  contentItemId: 'content-1',
  scheduledAtUtc: '2026-11-07T02:00:00.000Z',
  versionId: 'version-12345678',
  approvalId: 'approval-1',
  pageName: 'Page Hà Nội',
  contentTitle: 'Bài Black Friday',
};

const duplicateWarning: CampaignWarning = {
  code: 'DUPLICATE_WINDOW',
  pageId: 'page-1',
  contentId: 'content-1',
  scheduledAt: previewRow.scheduledAtUtc,
  message: 'Trùng lịch trong cửa sổ 15 phút',
};

describe('WEB-02 campaign wizard', () => {
  it('hiển thị đúng 4 bước và chuyển bước khi bấm', () => {
    const onStepChange = vi.fn();
    render(<CampaignWizardNav step={1} onStepChange={onStepChange} />);
    expect(screen.getAllByRole('button')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: '3. Nội dung' }));
    expect(onStepChange).toHaveBeenCalledWith(3);
  });

  it('cross promo có 5 bước và Page mục tiêu đứng đầu', () => {
    const onStepChange = vi.fn();
    render(<CampaignWizardNav step={1} onStepChange={onStepChange} crossPromo />);
    expect(screen.getAllByRole('button')).toHaveLength(5);
    expect(screen.getByRole('button', { name: '1. Page mục tiêu' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '3. Page nguồn' }));
    expect(onStepChange).toHaveBeenCalledWith(3);
  });

  it('đọc step hợp lệ từ query string', () => {
    expect(campaignWizardStepFromSearch('?step=4')).toBe(4);
    expect(campaignWizardStepFromSearch('?step=2')).toBe(2);
    expect(campaignWizardStepFromSearch('?step=5')).toBe(5);
  });

  it('query step sai quay về bước 1', () => {
    expect(campaignWizardStepFromSearch('?step=9')).toBe(1);
    expect(campaignWizardStepFromSearch('')).toBe(1);
  });

  it('kéo nội dung đổi đúng thứ tự', () => {
    expect(moveCampaignContent(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(moveCampaignContent(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
  });

  it('không đổi mảng khi id kéo không tồn tại', () => {
    const current = ['a', 'b'];
    expect(moveCampaignContent(current, 'x', 'b')).toBe(current);
  });

  it('nhận diện conflict đúng item preview', () => {
    expect(campaignPreviewRowHasConflict(previewRow, [duplicateWarning])).toBe(true);
    expect(campaignPreviewRowHasConflict({ ...previewRow, pageId: 'page-2' }, [duplicateWarning])).toBe(
      false,
    );
  });

  it('render conflict bằng hàng đỏ có data-conflict', () => {
    const { container } = render(<CampaignPreviewTable plan={[previewRow]} warnings={[duplicateWarning]} />);
    expect(screen.getByText('Page Hà Nội')).toBeTruthy();
    expect(container.querySelector('tr[data-conflict="true"]')).toBeTruthy();
  });

  it('preview rỗng có empty state', () => {
    render(<CampaignPreviewTable plan={[]} warnings={[]} />);
    expect(screen.getByText('Không có item hợp lệ để generate.')).toBeTruthy();
  });

  it('preview cross promo hiện body và link đã render', () => {
    const facebookTestLink = `https://${['www.facebook', 'com'].join('.')}/page-provider-1`;
    const row: CampaignPreviewRow = {
      ...previewRow,
      renderedBody: 'Theo dõi @[page-provider-1]',
      renderedLink: facebookTestLink,
    };
    render(<CampaignPreviewTable plan={[row]} warnings={[]} />);
    expect(screen.getByText('Nội dung sau render')).toBeTruthy();
    expect(screen.getByText(/@\[page-provider-1\]/)).toBeTruthy();
    expect(screen.getByText(facebookTestLink)).toBeTruthy();
    expect(campaignPreviewRendered(row)).toEqual({
      body: 'Theo dõi @[page-provider-1]',
      link: facebookTestLink,
    });
  });

  it('normalize gợi ý Page nguồn từ contract snake_case', () => {
    expect(
      normalizeCampaignSourceSuggestions({
        data: [
          {
            page_id: 'page-2',
            name: 'Page nguồn',
            followers: 2500,
            brand_id: 'brand-1',
            same_brand: true,
            shared_group_ids: ['group-1'],
          },
        ],
      }),
    ).toEqual([
      {
        pageId: 'page-2',
        name: 'Page nguồn',
        followers: 2500,
        brandId: 'brand-1',
        sameBrand: true,
        sharedGroupIds: ['group-1'],
      },
    ]);
  });

  it('normalize growth T0/T7/T14 và baseline comparison', () => {
    const growth = normalizeCampaignGrowth({
      data: {
        campaign_id: 'campaign-1',
        target_page_id: 'page-1',
        target_page_name: 'Page mục tiêu',
        published_count: 2,
        baseline: { date: '2026-10-24', followers: 900 },
        t0: { date: '2026-11-07', followers: 1000 },
        t7: { date: '2026-11-14', followers: 1100, delta: 100, delta_pct: 10 },
        t14: { date: '2026-11-21', followers: 1200, delta: 200, delta_pct: 20 },
        baseline_comparison: { delta: 100, delta_pct: 11.111 },
      },
    });
    expect(growth?.targetPageName).toBe('Page mục tiêu');
    expect(growth?.t14.deltaPct).toBe(20);
    expect(growth?.baselineComparison.delta).toBe(100);
  });

  it('growth card hiển thị đủ mốc và số publication', () => {
    const growth = normalizeCampaignGrowth({
      data: {
        campaign_id: 'campaign-1',
        target_page_id: 'page-1',
        target_page_name: 'Page mục tiêu',
        published_count: 3,
        baseline: { date: '2026-10-24', followers: 90 },
        t0: { date: '2026-11-07', followers: 100 },
        t7: { date: '2026-11-14', followers: 120, delta: 20, delta_pct: 20 },
        t14: { date: '2026-11-21', followers: 140, delta: 40, delta_pct: 40 },
        baseline_comparison: { delta: 10, delta_pct: 11.1 },
      },
    });
    render(<CampaignGrowthCard growth={growth} />);
    expect(screen.getByRole('heading', { name: 'Hiệu quả đẩy chéo' })).toBeTruthy();
    expect(screen.getByText(/3 publication đã đăng/)).toBeTruthy();
    expect(screen.getByText('T0+14')).toBeTruthy();
  });

  it('progress hiển thị badge tiếng Việt thay JSON thô', () => {
    render(<CampaignProgressBadges counts={{ scheduled: 2, published: 1, failed_retryable: 0 }} />);
    expect(screen.getByText('Đã lên lịch: 2')).toBeTruthy();
    expect(screen.getByText('Đã đăng: 1')).toBeTruthy();
    expect(screen.queryByText(/\{"scheduled"/)).toBeNull();
  });

  it('fixed slots parse và giữ timezone', () => {
    const result = campaignSettingsFromForm({
      timezone: 'Asia/Ho_Chi_Minh',
      mode: 'fixed_slots',
      slots: '09:00, 14:00',
      intervalMinutes: '120',
      daysOfWeek: [1, 2, 3],
      startIso: '2026-11-07T02:00:00.000Z',
      endIso: '2026-11-14T02:00:00.000Z',
      distribution: 'round_robin',
      jitterMinutes: 5,
    });
    expect(result.schedule.slots).toEqual(['09:00', '14:00']);
    expect(result.timezone).toBe('Asia/Ho_Chi_Minh');
  });

  it('interval dưới 15 phút bị chặn', () => {
    expect(() =>
      campaignSettingsFromForm({
        timezone: 'Asia/Ho_Chi_Minh',
        mode: 'interval',
        slots: '',
        intervalMinutes: '10',
        daysOfWeek: [1],
        startIso: '2026-11-07T02:00:00.000Z',
        endIso: '2026-11-14T02:00:00.000Z',
        distribution: 'round_robin',
        jitterMinutes: 0,
      }),
    ).toThrow('intervalMinutes >= 15');
  });

  it('form tạo campaign lấy timezone mặc định từ organization', async () => {
    mockedApiFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/org/brands') return json({ data: [] });
      if (url === '/api/v1/org') return json({ timezone: 'Asia/Tokyo' });
      throw new Error(`Unexpected API call: ${url}`);
    });

    render(
      <MemoryRouter>
        <CampaignCreateScreen />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect((screen.getByLabelText('Timezone') as HTMLInputElement).value).toBe('Asia/Tokyo'),
    );
  });

  it('fallback timezone trình duyệt khi organization không trả timezone', async () => {
    mockedApiFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/org/brands') return json({ data: [] });
      if (url === '/api/v1/org') return new Response('{}', { status: 500 });
      throw new Error(`Unexpected API call: ${url}`);
    });

    render(
      <MemoryRouter>
        <CampaignCreateScreen />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect((screen.getByLabelText('Timezone') as HTMLInputElement).value).toBe(browserTimezone()),
    );
    expect(screen.getByText(/Lấy theo múi giờ trình duyệt:/)).toBeTruthy();
  });

  it('không tự chèn timezone cứng khi form thiếu timezone', () => {
    expect(() =>
      campaignSettingsFromForm({
        timezone: '',
        mode: 'fixed_slots',
        slots: '09:00',
        intervalMinutes: '120',
        daysOfWeek: [1],
        startIso: '2026-11-07T02:00:00.000Z',
        endIso: '2026-11-14T02:00:00.000Z',
        distribution: 'round_robin',
        jitterMinutes: 0,
      }),
    ).toThrow('timezone');
  });
});
