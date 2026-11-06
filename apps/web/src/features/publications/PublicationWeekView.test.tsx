import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PublicationWeekView,
  mondayOf,
  publicationDayKey,
  publicationStatusLabel,
  publicationsByWeek,
  weekDays,
} from './PublicationWeekView';
import type { PublicationRow } from './PublicationsScreen';

afterEach(() => cleanup());

function row(overrides: Partial<PublicationRow> = {}): PublicationRow {
  return {
    id: 'pub-1',
    status: 'scheduled',
    facebookPageId: 'page-1',
    contentItemId: 'content-1',
    campaignId: null,
    scheduledAt: '2026-11-04T02:00:00.000Z',
    publishedAt: null,
    providerPermalink: null,
    generation: 1,
    needsReviewReason: null,
    ...overrides,
  };
}

describe('WEB-02 publication week view', () => {
  it('mondayOf đưa ngày về thứ Hai cùng tuần', () => {
    expect(publicationDayKey(mondayOf(new Date('2026-11-06T12:00:00+07:00')))).toBe('2026-11-02');
  });

  it('weekDays luôn có 7 ngày liên tiếp', () => {
    const days = weekDays(new Date('2026-11-06T12:00:00+07:00'));
    expect(days).toHaveLength(7);
    expect(publicationDayKey(days[0]!)).toBe('2026-11-02');
    expect(publicationDayKey(days[6]!)).toBe('2026-11-08');
  });

  it('group publication đúng ngày và sort theo giờ', () => {
    const anchor = new Date('2026-11-06T12:00:00+07:00');
    const rows = [
      row({ id: 'late', scheduledAt: '2026-11-04T08:00:00+07:00' }),
      row({ id: 'early', scheduledAt: '2026-11-04T07:00:00+07:00' }),
    ];
    expect(
      publicationsByWeek(rows, anchor)
        .get('2026-11-04')
        ?.map((item) => item.id),
    ).toEqual(['early', 'late']);
  });

  it('provider_processing có nhãn riêng', () => {
    expect(publicationStatusLabel(row({ status: 'published', provider_processing: true }))).toBe(
      'Meta đang xử lý',
    );
  });

  it('scheduled có pausedAt hiển thị tạm dừng', () => {
    expect(publicationStatusLabel(row({ pausedAt: '2026-11-04T01:00:00Z' }))).toBe('Đã tạm dừng');
  });

  it('render đúng 7 cột và click card mở publication', () => {
    const onSelect = vi.fn();
    const anchor = new Date('2026-11-06T12:00:00+07:00');
    render(
      <PublicationWeekView
        rows={[row({ campaignId: 'campaign-1' })]}
        anchor={anchor}
        pageNames={{ 'page-1': 'Page Hà Nội' }}
        campaignNames={{ 'campaign-1': 'Black Friday' }}
        onSelect={onSelect}
      />,
    );
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(7);
    expect(screen.queryByText('page-1')).toBeNull();
    expect(screen.getByText('Campaign: Black Friday')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Page: Page Hà Nội/ }));
    expect(onSelect).toHaveBeenCalledWith('pub-1');
  });
});
