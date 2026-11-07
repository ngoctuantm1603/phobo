import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const META_WATCH_SOURCES = [
  {
    slug: 'graph-api-changelog',
    title: 'Meta Graph API Changelog',
    url: 'https://developers.facebook.com/docs/graph-api/changelog/?locale=en_US',
  },
  {
    slug: 'graph-api-versions',
    title: 'Meta Graph API Versions',
    url: 'https://developers.facebook.com/docs/graph-api/changelog/versions/?locale=en_US',
  },
  {
    slug: 'marketing-api-changelog',
    title: 'Meta Marketing API Changelog',
    url: 'https://developers.facebook.com/docs/marketing-api/changelog/?locale=en_US',
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_PATTERN =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE_PATTERN =
  '(?:\\d{4}-\\d{2}-\\d{2}|(?:Ngày\\s+)?\\d{1,2}\\/\\d{1,2}\\/\\d{4}|' +
  MONTH_PATTERN +
  '\\s+\\d{1,2}(?:,\\s*|\\s+)\\d{4}|\\d{1,2}\\s+' +
  MONTH_PATTERN +
  '\\s+\\d{4})';

export function extractMainText(html) {
  const source = String(html ?? '');
  const candidates = [
    /<main\b[^>]*>([\s\S]*?)<\/main>/i,
    /<article\b[^>]*>([\s\S]*?)<\/article>/i,
    /<([a-z][\w:-]*)\b[^>]*\brole\s*=\s*["']main["'][^>]*>([\s\S]*?)<\/\1>/i,
    /<body\b[^>]*>([\s\S]*?)<\/body>/i,
  ];
  let content = source;
  for (const pattern of candidates) {
    const match = source.match(pattern);
    if (!match) continue;
    content = match[2] ?? match[1] ?? source;
    break;
  }

  content = content
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(?:p|div|section|article|h[1-6]|li|tr|table|ul|ol|dl|dt|dd)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return normalizeText(decodeHtmlEntities(content));
}

export function normalizeText(input) {
  return String(input ?? '')
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\t\f\v ]+/g, ' ').trim())
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1]))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function hashText(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function compareGraphVersions(left, right) {
  const a = parseGraphVersion(left);
  const b = parseGraphVersion(right);
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  if (a.major !== b.major) return a.major - b.major;
  return a.minor - b.minor;
}

export function inspectGraphVersions(text, configuredVersion, now = new Date()) {
  const normalizedConfigured = normalizeGraphVersion(configuredVersion);
  const versions = [
    ...new Set(
      [...String(text).matchAll(/\bv(\d{1,3})\.(\d{1,3})\b/gi)].map(
        (match) => `v${Number(match[1])}.${Number(match[2])}`,
      ),
    ),
  ];
  versions.sort(compareGraphVersions);
  const latestVersion = versions.at(-1) ?? normalizedConfigured ?? null;
  const configuredExpiresAt = normalizedConfigured
    ? findExpirationForVersion(String(text), normalizedConfigured)
    : null;
  const daysRemaining = configuredExpiresAt
    ? Math.floor((Date.parse(configuredExpiresAt + 'T00:00:00Z') - now.getTime()) / DAY_MS)
    : null;

  return {
    configuredVersion: normalizedConfigured,
    latestVersion,
    configuredExpiresAt,
    daysRemaining,
    warning: daysRemaining !== null && daysRemaining < 90,
  };
}

export async function runMetaWatch({
  rootDir = process.cwd(),
  fetchImpl = fetch,
  now = new Date(),
  sources = META_WATCH_SOURCES,
  configuredVersion,
} = {}) {
  const docsDir = join(rootDir, 'docs', 'meta-watch');
  const statePath = join(docsDir, 'state.json');
  const previousState = await readJsonIfExists(statePath);
  const checkedAt = now.toISOString();
  const changedSources = [];
  const errors = [];
  const warnings = [];
  const successfulTexts = [];
  const nextSources = { ...(previousState?.sources ?? {}) };
  const seenHashes = new Map();

  await mkdir(docsDir, { recursive: true });

  for (const source of sources) {
    try {
      const text = await fetchAndExtract(source.url, fetchImpl);
      const hash = hashText(text);
      const duplicate = seenHashes.get(hash);
      if (duplicate) {
        const previous = previousState?.sources?.[source.slug];
        delete nextSources[source.slug];
        await rm(join(docsDir, source.slug + '.md'), { force: true });
        warnings.push({
          kind: 'duplicate_source',
          slug: source.slug,
          url: source.url,
          duplicateOf: duplicate.slug,
          message: `Nội dung trùng ${duplicate.slug}; bỏ snapshot trùng khỏi state.`,
        });
        if (previous) {
          changedSources.push({
            slug: source.slug,
            url: source.url,
            oldHash: previous.hash ?? null,
            newHash: null,
            duplicateOf: duplicate.slug,
          });
        }
        continue;
      }
      seenHashes.set(hash, source);
      const previous = previousState?.sources?.[source.slug];
      const changed = previous?.hash !== hash;
      successfulTexts.push(text);
      nextSources[source.slug] = {
        url: source.url,
        hash,
        capturedAt: changed ? checkedAt : (previous?.capturedAt ?? checkedAt),
      };
      if (!changed) continue;

      await writeFile(
        join(docsDir, source.slug + '.md'),
        renderSnapshot(source, text, hash, checkedAt),
        'utf8',
      );
      changedSources.push({
        slug: source.slug,
        url: source.url,
        oldHash: previous?.hash ?? null,
        newHash: hash,
      });
    } catch (error) {
      errors.push({
        slug: source.slug,
        url: source.url,
        message: safeErrorMessage(error),
      });
    }
  }

  const resolvedConfiguredVersion =
    normalizeGraphVersion(configuredVersion) ??
    normalizeGraphVersion(process.env.META_GRAPH_VERSION) ??
    (await readDefaultGraphVersion(rootDir));
  const versionText = successfulTexts.join('\n');
  const inspected = inspectGraphVersions(versionText, resolvedConfiguredVersion, now);
  const previousGraph = previousState?.graph ?? null;
  const graph = {
    configuredVersion: inspected.configuredVersion,
    latestVersion: inspected.latestVersion ?? previousGraph?.latestVersion ?? null,
    configuredExpiresAt:
      inspected.configuredExpiresAt ??
      (previousGraph?.configuredVersion === inspected.configuredVersion
        ? (previousGraph?.configuredExpiresAt ?? null)
        : null),
  };
  const daysRemaining = graph.configuredExpiresAt
    ? Math.floor((Date.parse(graph.configuredExpiresAt + 'T00:00:00Z') - now.getTime()) / DAY_MS)
    : null;
  const versionWarning =
    graph.configuredVersion && graph.configuredExpiresAt && daysRemaining !== null && daysRemaining < 90
      ? {
          event: 'meta.version_warning',
          configuredVersion: graph.configuredVersion,
          latestVersion: graph.latestVersion,
          expiresAt: graph.configuredExpiresAt,
          daysRemaining,
        }
      : null;

  const graphChanged = stableJson(previousGraph) !== stableJson(graph);
  const sourceStateChanged = stableJson(previousState?.sources ?? {}) !== stableJson(nextSources);
  const initialized = !previousState;
  const changed = changedSources.length > 0 || sourceStateChanged || graphChanged || initialized;
  if (changed) {
    const nextState = {
      schemaVersion: 1,
      updatedAt: checkedAt,
      sources: nextSources,
      graph,
    };
    await writeFile(statePath, JSON.stringify(nextState, null, 2) + '\n', 'utf8');
  }

  return {
    schemaVersion: 1,
    checkedAt,
    initialized,
    changed,
    changedSources,
    errors,
    warnings,
    graph: {
      ...graph,
      daysRemaining,
    },
    versionWarning,
  };
}

async function fetchAndExtract(url, fetchImpl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('meta_watch_timeout')), 20_000);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'en-US,en;q=0.9',
        'user-agent': 'PhoBo-Meta-Watch/1.0 (+https://github.com/ngoctuantm1603/phobo)',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    const text = extractMainText(html);
    if (text.length < 200) throw new Error('Nội dung chính quá ngắn sau khi chuẩn hóa');
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

async function readDefaultGraphVersion(rootDir) {
  try {
    const source = await readFile(join(rootDir, 'packages', 'meta-adapter', 'src', 'core.ts'), 'utf8');
    const match = source.match(/graphVersion:\s*['"](v?\d+\.\d+)['"]/);
    return normalizeGraphVersion(match?.[1]);
  } catch {
    return null;
  }
}

function renderSnapshot(source, text, hash, capturedAt) {
  return [
    `# ${source.title}`,
    '',
    `- Nguồn: ${source.url}`,
    `- Snapshot: ${capturedAt}`,
    `- SHA-256: \`${hash}\``,
    '',
    '## Nội dung chuẩn hóa',
    '',
    '```text',
    text,
    '```',
    '',
  ].join('\n');
}

function findExpirationForVersion(text, version) {
  const escapedVersion = escapeRegExp(version);
  const versionMatch = new RegExp(`\\b${escapedVersion}\\b`, 'i').exec(text);
  if (!versionMatch) return null;
  const tail = text.slice(versionMatch.index + versionMatch[0].length);
  const nextVersionIndex = tail.search(/\bv\d{1,3}\.\d{1,3}\b/i);
  const segment = tail.slice(0, nextVersionIndex >= 0 ? Math.min(nextVersionIndex, 1600) : 1600);
  const keywordPattern = new RegExp(
    `(?:available\\s+(?:until|through)|expires?|expiration|end\\s+of\\s+availability|sunset|supported\\s+until)[^\\n]{0,100}(${DATE_PATTERN})`,
    'gi',
  );
  const keywordDates = [...segment.matchAll(keywordPattern)]
    .map((match) => toIsoDate(match[1]))
    .filter(Boolean);
  if (keywordDates.length) return keywordDates.sort().at(-1) ?? null;

  const allDatePattern = new RegExp(DATE_PATTERN, 'gi');
  const dates = [...segment.matchAll(allDatePattern)].map((match) => toIsoDate(match[0])).filter(Boolean);
  return dates.length >= 2 ? (dates.sort().at(-1) ?? null) : null;
}

function toIsoDate(value) {
  const raw = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const dayFirst = raw.match(/^(?:Ngày\s+)?(\d{1,2})\/(\d{1,2})\/(\d{4})$/i);
  if (dayFirst) {
    const day = Number(dayFirst[1]);
    const month = Number(dayFirst[2]);
    const year = Number(dayFirst[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return null;
    }
    return date.toISOString().slice(0, 10);
  }
  const normalized = raw.replace(/^(\w+\s+\d{1,2})(?:,\s*|\s+)(\d{4})$/, '$1, $2');
  const timestamp = Date.parse(normalized + ' UTC');
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10);
}

function parseGraphVersion(value) {
  const match = String(value ?? '')
    .trim()
    .match(/^v?(\d{1,3})\.(\d{1,3})$/i);
  return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}

function normalizeGraphVersion(value) {
  const parsed = parseGraphVersion(value);
  return parsed ? `v${parsed.major}.${parsed.minor}` : null;
}

function decodeHtmlEntities(value) {
  const named = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  };
  return String(value).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, key) => {
    const normalized = String(key).toLowerCase();
    if (normalized.startsWith('#x')) {
      const code = Number.parseInt(normalized.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    if (normalized.startsWith('#')) {
      const code = Number.parseInt(normalized.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    return named[normalized] ?? entity;
  });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stableJson(value) {
  return JSON.stringify(value ?? null);
}

async function readJsonIfExists(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return null;
    throw error;
  }
}

function safeErrorMessage(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\r\n]+/g, ' ').slice(0, 300);
}

function parseCliArgs(argv) {
  const options = { rootDir: process.cwd(), resultFile: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') {
      options.rootDir = resolve(argv[++index] ?? '');
      continue;
    }
    if (arg === '--result') {
      options.resultFile = resolve(argv[++index] ?? '');
      continue;
    }
    throw new Error(`Tham số không hỗ trợ: ${arg}`);
  }
  return options;
}

async function writeResultFile(path, result) {
  if (!path) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(result, null, 2) + '\n', 'utf8');
}

async function runCli() {
  const options = parseCliArgs(process.argv.slice(2));
  try {
    const result = await runMetaWatch({ rootDir: options.rootDir });
    await writeResultFile(options.resultFile, result);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.errors.length) process.exitCode = 2;
  } catch (error) {
    const failure = {
      schemaVersion: 1,
      checkedAt: new Date().toISOString(),
      initialized: false,
      changed: false,
      changedSources: [],
      errors: [],
      warnings: [],
      fatalError: safeErrorMessage(error),
      graph: null,
      versionWarning: null,
    };
    await writeResultFile(options.resultFile, failure);
    process.stderr.write('meta-watch fatal: ' + failure.fatalError + '\n');
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runCli();
