import { describe, expect, it } from 'vitest';
import { contentApprovalLabel } from './ContentScreens';

const ownedFeatureSources = import.meta.glob('../{auth,content,media,meta,notifications}/**/*.tsx', {
  eager: true,
  query: '?raw',
  import: 'default',
});

describe('content list polish', () => {
  it('hiển thị trạng thái duyệt bằng tiếng Việt', () => {
    expect(contentApprovalLabel('pending_approval')).toBe('Chờ duyệt');
    expect(contentApprovalLabel('approved')).toBe('Đã duyệt');
  });

  it('các feature owned không tự format ngày bằng toLocaleString', () => {
    for (const [path, source] of Object.entries(ownedFeatureSources)) {
      expect(String(source), path).not.toContain('.toLocaleString(');
    }
  });
});
