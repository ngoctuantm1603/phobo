import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const explicitEnv = process.argv.slice(2).find((arg) => arg !== '--');
const defaultEnv = existsSync(resolve(projectRoot, '.env.prod')) ? '.env.prod' : '.env.prod.example';
const envFile = explicitEnv ?? defaultEnv;
const envPath = resolve(projectRoot, envFile);
const composePath = resolve(projectRoot, 'infra/docker-compose.prod.yml');

function parseEnv(text) {
  const result = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) continue;
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    result.set(key, value);
  }
  return result;
}

function validHttps(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function validMasterKeys(value) {
  if (!value) return false;
  return value.split(',').every((entry) => {
    const separator = entry.indexOf(':');
    if (separator <= 0) return false;
    const encoded = entry.slice(separator + 1).trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
    const decoded = Buffer.from(encoded, 'base64');
    const normalizedInput = encoded.replace(/=+$/, '');
    const normalizedDecoded = decoded.toString('base64').replace(/=+$/, '');
    return decoded.length === 32 && normalizedDecoded === normalizedInput;
  });
}

function placeholderKeys(env) {
  const sample = /(REPLACE_|CHANGE[-_]?ME|CHANGEME|YOUR_|<[^>]+>|example\.(com|org|net))/i;
  return [...env.entries()].filter(([, value]) => sample.test(value)).map(([key]) => key);
}

function hasMigrateImage(compose) {
  const lines = compose.split(/\r?\n/);
  const start = lines.findIndex((line) => /^ {2}migrate:\s*$/.test(line));
  if (start < 0) return false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}\S/.test(lines[i])) break;
    if (/^ {4}image:\s*phobo-migrate(?::|\s|$)/.test(lines[i])) return true;
  }
  return false;
}

function positiveInteger(value) {
  return /^\d+$/.test(value ?? '') && Number(value) > 0;
}

if (!existsSync(envPath)) {
  console.error(`THIẾU: không tìm thấy file env ${envFile}`);
  process.exitCode = 1;
} else {
  const env = parseEnv(readFileSync(envPath, 'utf8'));
  const compose = readFileSync(composePath, 'utf8');
  const samples = placeholderKeys(env);
  const checks = [
    ['NODE_ENV=production', env.get('NODE_ENV') === 'production', 'NODE_ENV phải là production'],
    ['COOKIE_SECURE=true', env.get('COOKIE_SECURE') === 'true', 'Cookie production phải bật secure'],
    [
      'TRUST_PROXY khai báo rõ',
      ['true', 'false'].includes(env.get('TRUST_PROXY') ?? ''),
      'TRUST_PROXY phải là true hoặc false theo mô hình reverse proxy',
    ],
    [
      'META_REDIRECT_URI dùng HTTPS',
      validHttps(env.get('META_REDIRECT_URI') ?? ''),
      'Redirect URI production phải dùng https://',
    ],
    [
      'PHOBO_MASTER_KEYS đủ độ dài',
      validMasterKeys(env.get('PHOBO_MASTER_KEYS') ?? ''),
      'Mỗi key phải là kid:base64 và giải mã đúng 32 byte',
    ],
    [
      'Không còn giá trị mẫu',
      samples.length === 0,
      samples.length === 0 ? 'Không phát hiện placeholder' : `Cần thay giá trị mẫu ở: ${samples.join(', ')}`,
    ],
    [
      'API_RATE_LIMIT_WRITE_PER_MIN > 0',
      positiveInteger(env.get('API_RATE_LIMIT_WRITE_PER_MIN')),
      'Giới hạn write phải là số nguyên dương',
    ],
    [
      'API_RATE_LIMIT_UPLOAD_PER_MIN > 0',
      positiveInteger(env.get('API_RATE_LIMIT_UPLOAD_PER_MIN')),
      'Giới hạn upload phải là số nguyên dương',
    ],
    [
      'API_RATE_LIMIT_HEAVY_PER_MIN > 0',
      positiveInteger(env.get('API_RATE_LIMIT_HEAVY_PER_MIN')),
      'Giới hạn heavy phải là số nguyên dương',
    ],
    [
      'Compose có image phobo-migrate',
      hasMigrateImage(compose),
      'Service migrate phải dùng image phobo-migrate',
    ],
  ];

  console.log(`Go-live check: ${envFile}`);
  console.log('| Trạng thái | Hạng mục | Ghi chú |');
  console.log('| --- | --- | --- |');
  if (!env.get('XAI_API_KEY')?.trim()) {
    console.log('| CẢNH BÁO | XAI_API_KEY | Chưa cấu hình Grok thật; AI có thể tắt hoặc dùng fake. |');
  }
  for (const [label, ok, detail] of checks) {
    console.log(`| ${ok ? 'ĐẠT' : 'THIẾU'} | ${label} | ${detail} |`);
  }

  if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
}
