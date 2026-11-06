import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PageCapabilityBadges, type PageCapabilities } from './PagesScreen';

afterEach(() => cleanup());

describe('WEB-03 Page capabilities', () => {
  it('chỉ hiển thị ba capability bằng badge dễ đọc', () => {
    const capabilities = {
      canPublish: true,
      canReadInsights: false,
      canManageEngagement: true,
      providerInternalKey: 'không hiển thị',
    } as PageCapabilities;

    render(<PageCapabilityBadges capabilities={capabilities} />);

    expect(screen.getByText('Đăng bài: Có')).toBeTruthy();
    expect(screen.getByText('Insights: Không')).toBeTruthy();
    expect(screen.getByText('Tương tác: Có')).toBeTruthy();
    expect(screen.queryByText(/providerInternalKey/)).toBeNull();
    expect(screen.queryByText(/canPublish/)).toBeNull();
  });
});
