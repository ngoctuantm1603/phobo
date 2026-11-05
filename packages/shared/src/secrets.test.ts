import { describe, expect, it } from 'vitest';
import { createSecretBox, SecretKeyMissingError, SecretTamperedError } from './secrets.js';

const key1 = Buffer.alloc(32, 1);
const key2 = Buffer.alloc(32, 2);

describe('SecretBox', () => {
  it('round-trip 1000 lần, iv ngẫu nhiên và output không chứa plaintext', () => {
    const box = createSecretBox(
      new Map([
        ['k2', key2],
        ['k1', key1],
      ]),
      'k2',
    );
    const seen = new Set<string>();
    const seenIv = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const plain = 'same-token-secret';
      const aad = `facebook_pages:${i}:page_token`;
      const sealed = box.seal(plain, aad);
      expect(sealed).not.toContain(plain);
      expect(box.open(sealed, aad)).toEqual({ plain, kid: 'k2' });
      expect(seen.has(sealed)).toBe(false);
      seen.add(sealed);
      const iv = sealed.split(':')[3]!;
      expect(seenIv.has(iv)).toBe(false);
      seenIv.add(iv);
    }
  });

  it('AAD sai hoặc tag bị sửa → tampered', () => {
    const box = createSecretBox(new Map([['k1', key1]]), 'k1');
    const sealed = box.seal('secret', 'users:1:mfa_secret_enc');
    expect(() => box.open(sealed, 'users:2:mfa_secret_enc')).toThrow(SecretTamperedError);
    const parts = sealed.split(':');
    const tag = Buffer.from(parts[4]!, 'base64url');
    tag[0] ^= 1;
    parts[4] = tag.toString('base64url');
    expect(() => box.open(parts.join(':'), 'users:1:mfa_secret_enc')).toThrow(SecretTamperedError);

    const ctParts = sealed.split(':');
    const ct = Buffer.from(ctParts[5]!, 'base64url');
    ct[0] ^= 1;
    ctParts[5] = ct.toString('base64url');
    expect(() => box.open(ctParts.join(':'), 'users:1:mfa_secret_enc')).toThrow(SecretTamperedError);
  });

  it('kid lạ → missing key; needsRotation theo active kid', () => {
    const oldBox = createSecretBox(new Map([['old', key1]]), 'old');
    const sealed = oldBox.seal('secret', 'a');
    const nextBox = createSecretBox(
      new Map([
        ['new', key2],
        ['old', key1],
      ]),
      'new',
    );
    expect(nextBox.needsRotation(sealed)).toBe(true);
    expect(nextBox.needsRotation(nextBox.seal('secret', 'a'))).toBe(false);

    const foreign = sealed.replace('enc:v1:old:', 'enc:v1:missing:');
    expect(() => nextBox.open(foreign, 'a')).toThrow(SecretKeyMissingError);
  });
});
