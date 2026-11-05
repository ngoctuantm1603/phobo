import { describe, expect, it } from 'vitest';
import { classifyGraphError } from './index.js';

describe('classifyGraphError', () => {
  it('lỗi mạng trước khi gửi → NOT_SENT; sau khi gửi → SENT_UNKNOWN', () => {
    expect(classifyGraphError({ sent: false, networkError: true })).toBe('NOT_SENT');
    expect(classifyGraphError({ sent: true, networkError: true })).toBe('SENT_UNKNOWN');
  });
  it('190/200 → PERMISSION; rate limit → NOT_SENT; 5xx sau gửi → SENT_UNKNOWN', () => {
    expect(classifyGraphError({ sent: true, httpStatus: 400, code: 190 })).toBe('PERMISSION');
    expect(classifyGraphError({ sent: true, httpStatus: 403, code: 200 })).toBe('PERMISSION');
    expect(classifyGraphError({ sent: true, httpStatus: 400, code: 4 })).toBe('NOT_SENT');
    expect(classifyGraphError({ sent: true, httpStatus: 400, code: 613 })).toBe('NOT_SENT');
    expect(classifyGraphError({ sent: true, httpStatus: 429 })).toBe('NOT_SENT');
    expect(classifyGraphError({ sent: true, httpStatus: 503 })).toBe('SENT_UNKNOWN');
    expect(classifyGraphError({ sent: false, httpStatus: 500 })).toBe('NOT_SENT');
    expect(classifyGraphError({ sent: true, httpStatus: 400, code: 100 })).toBe('FATAL');
  });
});
