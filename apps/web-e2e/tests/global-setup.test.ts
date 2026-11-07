import { describe, expect, it } from 'vitest';
import { assertApiVersion } from '../global-setup.js';

describe('global setup API version guard', () => {
  it('accepts the API from the current worktree', () => {
    expect(() => assertApiVersion({ version: 'abc123' }, 'abc123')).not.toThrow();
  });

  it('fails clearly when port 3000 belongs to another worktree', () => {
    expect(() => assertApiVersion({ version: 'other-sha' }, 'abc123')).toThrow(
      'Cổng 3000 đang chạy code khác (sha other-sha), tắt tiến trình đó trước',
    );
  });
});
