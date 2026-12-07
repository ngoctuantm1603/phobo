// Redactor dùng chung cho log, attempt summary và audit payload (ARCHITECTURE-v0.2 §8).
const SENSITIVE_KEY =
  /(token|cookie|passw|secret|authorization|session|api_?key|license|signature|nonce|otpauth_uri)/i;
const EAA_TOKEN = /EAA[A-Za-z0-9]{20,}/g;
const KV_IN_STRING = /((?:access_?token|token|cookie|password|secret|api_?key)=)[^&\s"']+/gi;
const LONG_B64 = /[A-Za-z0-9+/=_-]{80,}/g;
const TELEGRAM_BOT_URL = /(https:\/\/api\.telegram\.org\/bot)[^/\s]+/gi;

export const REDACTED = '***';

export function redactString(input: string): string {
  return input
    .replace(TELEGRAM_BOT_URL, '$1***')
    .replace(EAA_TOKEN, 'EAA***')
    .replace(KV_IN_STRING, `$1${REDACTED}`)
    .replace(LONG_B64, '<b64***>');
}

export function redact<T>(value: T, depth = 0): T {
  if (depth > 12) return value;
  if (typeof value === 'string') return redactString(value) as T;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redact(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

export const PINO_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.token',
  '*.access_token',
  '*.password',
  '*.secret',
  '*.secret_base32',
  '*.otpauth_uri',
  'XAI_API_KEY',
  '*.XAI_API_KEY',
];
