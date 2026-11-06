import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../lib/api';
import { browserTimezone } from '../../lib/format';
import {
  CampaignCreateScreen,
  CampaignPreviewTable,
  CampaignProgressBadges,
  CampaignWizardNav,
  campaignPreviewRowHasConflict,
  campaignSettingsFromForm,
  campaignWizardStepFromSearch,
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

  it('đọc step hợp lệ từ query string', () => {
    expect(campaignWizardStepFromSearch('?step=4')).toBe(4);
    expect(campaignWizardStepFromSearch('?step=2')).toBe(2);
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
