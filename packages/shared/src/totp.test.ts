import { describe, expect, it } from 'vitest';
import { createTotpUri, generateTotpCode, generateTotpSecret, totpStep, verifyTotpCode } from './totp.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('TOTP RFC 6238', () => {
  it('khớp vector SHA1 ở ít nhất hai mốc (6 số cuối)', () => {
    expect(generateTotpCode(RFC_SECRET, 59_000)).toBe('287082');
    expect(generateTotpCode(RFC_SECRET, 1_111_111_109_000)).toBe('081804');
  });

  it('chấp nhận lệch ±1 bước và trả đúng step để chặn replay', () => {
    const now = 1_700_000_000_000;
    const previous = generateTotpCode(RFC_SECRET, now - 30_000);
    const next = generateTotpCode(RFC_SECRET, now + 30_000);
    expect(verifyTotpCode(RFC_SECRET, previous, now)).toBe(totpStep(now) - 1n);
    expect(verifyTotpCode(RFC_SECRET, next, now)).toBe(totpStep(now) + 1n);
    expect(verifyTotpCode(RFC_SECRET, generateTotpCode(RFC_SECRET, now - 60_000), now)).toBeNull();
  });

  it('sinh secret >=20 byte và URI chuẩn PhoBo', () => {
    const secret = generateTotpSecret();
    expect(secret.length).toBeGreaterThanOrEqual(32);
    expect(createTotpUri(secret, 'Owner@TDH.Local')).toBe(
      `otpauth://totp/PhoBo:owner%40tdh.local?secret=${secret}&issuer=PhoBo&algorithm=SHA1&digits=6&period=30`,
    );
  });
});
