import { describe, expect, it } from 'vitest';
import {
  escapeCsvCell,
  formatCrossPromoDelta,
  formatDelta,
  localizeSyncError,
  normalizeCrossPromoGrowthRow,
  normalizeSummaryRows,
  sortComparisonRows,
  sortSummaryRows,
  syncRunMessageClass,
} from './InsightsScreen';

const summary = normalizeSummaryRows({
  data: [
    {
      id: 'brand-1',
      name: '=Brand',
      page_count: 2,
      total: 100,
      followers: 30,
      delta_pct: -35,
      top_up: [{ name: 'A', delta_pct: 20 }],
      top_down: [{ name: 'B', delta_pct: -35 }],
    },
    {
      id: 'brand-2',
      name: 'Other',
      page_count: 1,
      total: 200,
      followers: 70,
      delta_pct: 25,
      top_up: [],
      top_down: [],
    },
    {
      id: 'brand-3',
      name: 'Empty',
      page_count: 0,
      total: null,
      followers: null,
      delta_pct: null,
      top_up: [],
      top_down: [],
    },
  ],
});

describe('WEB-04 báo cáo insights', () => {
  it('đọc nhóm brand từ JSON chuẩn', () => expect(summary).toHaveLength(3));
  it('giữ top tăng giảm theo tên', () => {
    expect(summary[0]?.topUp[0]?.name).toBe('A');
    expect(summary[0]?.topDown[0]?.deltaPct).toBe(-35);
  });
  it('sort tổng metric giảm dần', () =>
    expect(sortSummaryRows(summary, 'total', 'desc').map((row) => row.name)).toEqual([
      'Other',
      '=Brand',
      'Empty',
    ]));
  it('sort số page tăng dần', () =>
    expect(sortSummaryRows(summary, 'pageCount', 'asc').map((row) => row.pageCount)).toEqual([0, 1, 2]));
  it('sort phần trăm với null cuối', () =>
    expect(sortSummaryRows(summary, 'deltaPct', 'asc').map((row) => row.deltaPct)).toEqual([-35, 25, null]));
  it('CSV loại bỏ công thức bắt đầu bằng dấu bằng', () =>
    expect(escapeCsvCell('=HYPERLINK("evil")')).toBe('"\'=HYPERLINK(""evil"")"'));
  it('CSV bảo vệ dấu cộng, trừ, a còng, kể cả khoảng trắng', () => {
    for (const cell of ['+123', '-1', '@cmd', ' =sum(1)']) expect(escapeCsvCell(cell)).toContain("'");
  });
  it('CSV escape dấu nháy và dấu phẩy', () => expect(escapeCsvCell('A,"B"')).toBe('"A,""B"""'));
  it('delta tăng màu nghĩa mũi tên lên', () => expect(formatDelta(25)).toBe('↑ +25.0%'));
  it('delta giảm có mũi tên xuống', () => expect(formatDelta(-30)).toBe('↓ -30.0%'));
  it('delta kỳ trước bằng 0 không tính được', () => expect(formatDelta(null)).toBe('—'));
  it('lỗi token Meta được giải thích', () =>
    expect(localizeSyncError('OAuthException 190')).toMatch(/Token Meta/));
  it('lỗi quá giới hạn được giải thích', () => expect(localizeSyncError('RATE_LIMIT')).toMatch(/giới hạn/));
  it('lỗi không rõ giữ nguyên thông tin', () =>
    expect(localizeSyncError('UNEXPECTED_FAILURE')).toBe('UNEXPECTED_FAILURE'));
  it('hiển thị chỉ số thiếu như cảnh báo tiếng Việt, không phải lỗi đỏ', () => {
    expect(localizeSyncError('PARTIAL_METRICS')).toBe(
      'Meta từ chối một số chỉ số; các chỉ số còn lại đã lưu.',
    );
    expect(syncRunMessageClass('ok', 'PARTIAL_METRICS')).toBe('text-amber-700');
    expect(syncRunMessageClass('failed', 'FATAL')).toBe('text-red-700');
  });
  it('bảng Page hỗ trợ sort phần trăm âm', () => {
    const rows = [
      { pageId: 'a', name: 'A', current: 4, previous: 10, changePercent: -60 },
      { pageId: 'b', name: 'B', current: 12, previous: 10, changePercent: 20 },
    ];
    expect(sortComparisonRows(rows, 'changePercent', 'asc')[0]?.name).toBe('A');
  });
  it('normalize growth cross promo từ contract snake_case', () => {
    const row = normalizeCrossPromoGrowthRow(
      { id: 'campaign-1', name: 'Đẩy chéo Hà Nội' },
      {
        data: {
          target_page_name: 'Page mục tiêu',
          published_count: 4,
          t0: { followers: 1000 },
          t7: { delta: 120, delta_pct: 12 },
          t14: { delta: 250, delta_pct: 25 },
        },
      },
    );
    expect(row).toMatchObject({
      campaignId: 'campaign-1',
      targetPageName: 'Page mục tiêu',
      publishedCount: 4,
      t0Followers: 1000,
      t14DeltaPct: 25,
    });
  });
  it('format delta cross promo giữ cả số tuyệt đối và phần trăm', () => {
    expect(formatCrossPromoDelta(120, 12)).toBe('+120 (+12.0%)');
    expect(formatCrossPromoDelta(null, null)).toBe('—');
  });
});
