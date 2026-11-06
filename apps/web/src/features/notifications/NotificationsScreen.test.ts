import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_EVENT_OPTIONS,
  OPERATIONAL_ALERT_EVENTS,
  notificationEventLabel,
  toggleOperationalEvents,
} from './NotificationsScreen';

describe('notification operational presets', () => {
  it('chọn đủ cảnh báo vận hành nhưng giữ lựa chọn khác', () => {
    const result = toggleOperationalEvents(['digest.daily']);
    expect(result).toContain('digest.daily');
    for (const event of OPERATIONAL_ALERT_EVENTS) expect(result).toContain(event);
  });

  it('bỏ nhóm vận hành khi toàn bộ đã được chọn', () => {
    const result = toggleOperationalEvents(['digest.daily', ...OPERATIONAL_ALERT_EVENTS]);
    expect(result).toEqual(['digest.daily']);
  });

  it('có mô tả tiếng Việt cho digest.weekly', () => {
    expect(NOTIFICATION_EVENT_OPTIONS).toContainEqual([
      'digest.weekly',
      'Báo cáo hằng tuần',
      'Tóm tắt followers, Page tăng/giảm, kết quả đăng bài và kết nối mỗi tuần.',
    ]);
  });

  it('hiển thị nhãn tiếng Việt cùng event code và giữ fallback', () => {
    expect(notificationEventLabel('publication.failed')).toBe('Đăng bài thất bại · publication.failed');
    expect(notificationEventLabel('custom.event')).toBe('custom.event');
  });
});
