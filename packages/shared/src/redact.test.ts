import { describe, expect, it } from 'vitest';
import { redact, redactString, REDACTED } from './redact.js';

describe('redact', () => {
  it('che key nhạy cảm trong object lồng nhau', () => {
    const out = redact({ user: { access_token: 'EAAabc', name: 'x' }, list: [{ cookie: 'c_user=1' }] });
    expect(out.user.access_token).toBe(REDACTED);
    expect(out.user.name).toBe('x');
    expect(out.list[0]?.cookie).toBe(REDACTED);
  });

  it('che token EAA và query string trong chuỗi', () => {
    const s = redactString('url?access_token=EAAZZZZZZZZZZZZZZZZZZZZZZZZZ&x=1 EAAQQQQQQQQQQQQQQQQQQQQQQQQQ');
    expect(s).not.toContain('EAAZ');
    expect(s).not.toContain('EAAQ');
    expect(s).toContain('access_token=***');
  });

  it('không đụng giá trị thường', () => {
    expect(redact({ pageId: '123', count: 4 })).toEqual({ pageId: '123', count: 4 });
  });

  it('che secret MFA nhưng giữ error code phục vụ vận hành', () => {
    expect(
      redact({
        secret_base32: 'ABC',
        otpauth_uri: 'otpauth://x',
        code: '123456',
        providerErrorCode: 190,
      }),
    ).toEqual({
      secret_base32: REDACTED,
      otpauth_uri: REDACTED,
      code: '123456',
      providerErrorCode: 190,
    });
  });
});
