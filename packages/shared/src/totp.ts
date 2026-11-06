import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_WINDOW = 1;

export function generateTotpSecret(byteLength = 20): string {
  if (!Number.isInteger(byteLength) || byteLength < 20) throw new Error('TOTP secret cần ít nhất 20 byte');
  return encodeBase32(randomBytes(byteLength));
}

export function createTotpUri(secretBase32: string, email: string): string {
  const normalizedSecret = normalizeSecret(secretBase32);
  const label = `PhoBo:${encodeURIComponent(email.trim().toLowerCase())}`;
  return `otpauth://totp/${label}?secret=${normalizedSecret}&issuer=PhoBo&algorithm=SHA1&digits=6&period=30`;
}

export function totpStep(at: Date | number = Date.now()): bigint {
  const ms = at instanceof Date ? at.getTime() : at;
  return BigInt(Math.floor(ms / 1000 / TOTP_PERIOD_SECONDS));
}

export function generateTotpCode(secretBase32: string, at: Date | number = Date.now()): string {
  return codeForStep(secretBase32, totpStep(at));
}

/** Trả time-step đã khớp để caller có thể chặn replay trong cùng DB transaction. */
export function verifyTotpCode(
  secretBase32: string,
  code: string,
  at: Date | number = Date.now(),
  window = TOTP_WINDOW,
): bigint | null {
  if (!/^\d{6}$/.test(code) || !Number.isInteger(window) || window < 0) return null;
  const current = totpStep(at);
  for (let offset = -window; offset <= window; offset += 1) {
    const candidateStep = current + BigInt(offset);
    if (candidateStep < 0n) continue;
    const candidate = Buffer.from(codeForStep(secretBase32, candidateStep), 'ascii');
    const provided = Buffer.from(code, 'ascii');
    if (candidate.length === provided.length && timingSafeEqual(candidate, provided)) return candidateStep;
  }
  return null;
}

function codeForStep(secretBase32: string, step: bigint): string {
  const key = decodeBase32(normalizeSecret(secretBase32));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(step);
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

function normalizeSecret(value: string): string {
  const secret = value.replace(/\s+/g, '').replace(/=+$/g, '').toUpperCase();
  if (!secret || !/^[A-Z2-7]+$/.test(secret)) throw new Error('TOTP secret base32 không hợp lệ');
  return secret;
}

function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function decodeBase32(secret: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of secret) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error('TOTP secret base32 không hợp lệ');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
