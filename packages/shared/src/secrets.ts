import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const PREFIX = 'enc:v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

export class SecretKeyMissingError extends Error {
  readonly code = 'SECRET_KEY_MISSING';
  constructor(readonly kid: string) {
    super(`Không có khóa chủ cho kid '${kid}'`);
    this.name = 'SecretKeyMissingError';
  }
}

export class SecretTamperedError extends Error {
  readonly code = 'SECRET_TAMPERED';
  constructor() {
    super('Secret không hợp lệ hoặc AAD không khớp');
    this.name = 'SecretTamperedError';
  }
}

export class SecretFormatError extends Error {
  readonly code = 'SECRET_FORMAT';
  constructor() {
    super('Định dạng secret không hợp lệ');
    this.name = 'SecretFormatError';
  }
}

export interface SecretBox {
  seal(plain: string, aad?: string): string;
  open(sealed: string, aad?: string): { plain: string; kid: string };
  needsRotation(sealed: string): boolean;
}

export function createSecretBox(keys: Map<string, Buffer>, activeKid: string): SecretBox {
  const activeKey = keys.get(activeKid);
  if (!activeKey) throw new SecretKeyMissingError(activeKid);
  validateKey(activeKey, activeKid);
  for (const [kid, key] of keys) validateKey(key, kid);

  return {
    seal(plain, aad) {
      const iv = randomBytes(IV_BYTES);
      const plainBytes = Buffer.from(plain, 'utf8');
      try {
        const cipher = createCipheriv('aes-256-gcm', activeKey, iv, { authTagLength: TAG_BYTES });
        if (aad !== undefined) cipher.setAAD(Buffer.from(aad, 'utf8'));
        const ciphertext = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
        const tag = cipher.getAuthTag();
        return [
          PREFIX,
          activeKid,
          iv.toString('base64url'),
          tag.toString('base64url'),
          ciphertext.toString('base64url'),
        ].join(':');
      } finally {
        plainBytes.fill(0);
      }
    },

    open(sealed, aad) {
      const parsed = parseSealed(sealed);
      const key = keys.get(parsed.kid);
      if (!key) throw new SecretKeyMissingError(parsed.kid);
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, parsed.iv, { authTagLength: TAG_BYTES });
        if (aad !== undefined) decipher.setAAD(Buffer.from(aad, 'utf8'));
        decipher.setAuthTag(parsed.tag);
        const plainBytes = Buffer.concat([decipher.update(parsed.ciphertext), decipher.final()]);
        try {
          return { plain: plainBytes.toString('utf8'), kid: parsed.kid };
        } finally {
          plainBytes.fill(0);
        }
      } catch (error) {
        if (error instanceof SecretKeyMissingError || error instanceof SecretFormatError) throw error;
        throw new SecretTamperedError();
      }
    },

    needsRotation(sealed) {
      return parseSealed(sealed).kid !== activeKid;
    },
  };
}

function validateKey(key: Buffer, kid: string): void {
  if (key.length !== 32) throw new Error(`Khóa '${kid}' phải dài đúng 32 byte`);
}

function parseSealed(sealed: string) {
  const parts = sealed.split(':');
  if (parts.length !== 6 || parts[0] !== 'enc' || parts[1] !== 'v1') throw new SecretFormatError();
  const [, , kid, ivRaw, tagRaw, ctRaw] = parts;
  if (!kid || !ivRaw || !tagRaw || ctRaw === undefined) throw new SecretFormatError();
  if (!B64URL_RE.test(ivRaw) || !B64URL_RE.test(tagRaw) || (ctRaw.length > 0 && !B64URL_RE.test(ctRaw))) {
    throw new SecretFormatError();
  }
  const iv = Buffer.from(ivRaw, 'base64url');
  const tag = Buffer.from(tagRaw, 'base64url');
  const ciphertext = Buffer.from(ctRaw, 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new SecretFormatError();
  return { kid, iv, tag, ciphertext };
}
