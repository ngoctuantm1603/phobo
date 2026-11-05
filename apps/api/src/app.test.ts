import { describe, expect, it } from 'vitest';
import { resolveRequestId } from './app.js';

const VALID_RID = '123e4567-e89b-42d3-a456-426614174000';
const VALID_V7_RID = '019a5514-6d31-7000-8000-000000000001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('request id', () => {
  it('giữ X-Request-Id hợp lệ', () => {
    expect(resolveRequestId(VALID_RID)).toBe(VALID_RID);
    expect(resolveRequestId(VALID_V7_RID)).toBe(VALID_V7_RID);
  });

  it('không tin request id sai định dạng', () => {
    const generated = resolveRequestId('attacker-controlled');
    expect(generated).not.toBe('attacker-controlled');
    expect(generated).toMatch(UUID);
  });
});
