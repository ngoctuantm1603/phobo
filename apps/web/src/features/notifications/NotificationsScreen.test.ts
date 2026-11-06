import { describe, expect, it } from 'vitest';
import { OPERATIONAL_ALERT_EVENTS, toggleOperationalEvents } from './NotificationsScreen';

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
});
