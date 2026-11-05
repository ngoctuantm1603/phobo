import {
  DEFAULT_META_CONFIG,
  MetaApiError,
  classifyGraphError,
  type FrozenPayload,
  type InternalMetric,
  type LoadedMetaMedia,
  type ManagedPage,
  type MetaAdapter,
  type MetaAdapterConfig,
  type MetaAdapterOptions,
  type MetaOperation,
  type MetaUsageSnapshot,
  type MetricPoint,
  type PageCapabilities,
  type PublishHooks,
  type PublishedPost,
} from './core.js';
import { TokenBucketRateLimiter } from './limiter.js';

const GRAPH_HOST = 'https://graph.facebook.com';
const OAUTH_HOST = 'https://www.facebook.com';
const DEFAULT_READ_TIMEOUT_MS = 8_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;
const DEFAULT_RATE_LIMIT_RETRY_MS = 1_000;

interface GraphErrorBody {
  error?: {
    code?: number;
    error_subcode?: number;
  };
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  token?: string;
  pageId?: string;
  query?: Record<string, string | number | undefined>;
  body?: FormData | URLSearchParams;
  timeoutMs?: number;
  write?: boolean;
  signal?: AbortSignal;
}

export interface MetaAdapterEnv {
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_GRAPH_VERSION?: string;
}

export class GraphMetaAdapter implements MetaAdapter {
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly logger: MetaAdapterOptions['logger'];
  private readonly limiter: NonNullable<MetaAdapterOptions['limiter']>;
  private readonly readTimeoutMs: number;
  private readonly uploadTimeoutMs: number;

  constructor(
    private readonly config: MetaAdapterConfig,
    private readonly options: MetaAdapterOptions = {},
  ) {
    if (!options.fetch && typeof globalThis.fetch !== 'function') {
      throw new Error('GraphMetaAdapter cần fetch implementation');
    }
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.logger = options.logger;
    this.limiter = options.limiter ?? new TokenBucketRateLimiter();
    this.readTimeoutMs = options.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    this.uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  }

  buildAuthorizeUrl(state: string, redirectUri: string, scopes: readonly string[]): string {
    const url = new URL(`${OAUTH_HOST}/${this.config.graphVersion}/dialog/oauth`);
    url.searchParams.set('client_id', this.config.appId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('scope', scopes.join(','));
    return url.toString();
  }

  async exchangeCode(
    code: string,
    redirectUri: string,
    signal?: AbortSignal,
  ): Promise<{
    providerUserId: string;
    userToken: string;
    expiresAt: string | null;
    scopes: string[];
  }> {
    const shortBody = new URLSearchParams();
    shortBody.set('client_id', this.config.appId);
    shortBody.set('client_secret', this.config.appSecret);
    shortBody.set('redirect_uri', redirectUri);
    shortBody.set('code', code);
    const short = await this.requestJson<{ access_token: string; expires_in?: number }>(
      'exchangeCode',
      'oauth/access_token',
      {
        method: 'POST',
        body: shortBody,
        signal,
      },
    );
    const longBody = new URLSearchParams();
    longBody.set('grant_type', 'fb_exchange_token');
    longBody.set('client_id', this.config.appId);
    longBody.set('client_secret', this.config.appSecret);
    longBody.set('fb_exchange_token', short.access_token);
    const long = await this.requestJson<{ access_token: string; expires_in?: number }>(
      'exchangeLongLivedToken',
      'oauth/access_token',
      {
        method: 'POST',
        body: longBody,
        signal,
      },
    );
    const permissions = await this.requestJson<{
      data?: Array<{ permission?: string; status?: string }>;
    }>('listScopes', 'me/permissions', { token: long.access_token, signal });
    const profile = await this.requestJson<{ id?: string }>('getUserProfile', 'me', {
      query: { fields: 'id' },
      token: long.access_token,
      signal,
    });
    const expiresIn = long.expires_in ?? short.expires_in ?? 60 * 24 * 60 * 60;
    return {
      providerUserId: requiredId(profile.id, 'getUserProfile'),
      userToken: long.access_token,
      expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
      scopes: (permissions.data ?? [])
        .filter((item) => item.status === 'granted' && typeof item.permission === 'string')
        .map((item) => item.permission as string),
    };
  }

  async listManagedPages(
    userToken: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<{ pages: ManagedPage[]; next?: string }> {
    const response = await this.requestJson<{
      data?: Array<{
        id?: string;
        name?: string;
        category?: string;
        access_token?: string;
        tasks?: string[];
        picture?: { data?: { url?: string } };
      }>;
      paging?: { cursors?: { after?: string }; next?: string };
    }>('listManagedPages', 'me/accounts', {
      token: userToken,
      query: {
        fields: 'id,name,category,access_token,tasks,picture.width(80).height(80)',
        limit: 100,
        after: cursor,
      },
      signal,
    });
    const pages = (response.data ?? [])
      .filter((page) => Boolean(page.id && page.name && page.access_token))
      .map((page) => ({
        id: page.id as string,
        name: page.name as string,
        category: page.category ?? null,
        tasks: page.tasks ?? [],
        pageToken: page.access_token as string,
        pictureUrl: page.picture?.data?.url ?? null,
      }));
    const next = response.paging?.next ? response.paging.cursors?.after : undefined;
    return next ? { pages, next } : { pages };
  }

  async checkCapabilities(pageToken: string, signal?: AbortSignal): Promise<PageCapabilities> {
    const response = await this.requestJson<{ tasks?: string[] }>('checkCapabilities', 'me', {
      token: pageToken,
      query: { fields: 'tasks' },
      signal,
    });
    const tasks = new Set(response.tasks ?? []);
    return {
      canPublish: tasks.has('CREATE_CONTENT'),
      canManageEngagement: tasks.has('MODERATE'),
      canReadInsights: tasks.has('ANALYZE'),
      checkedAt: new Date().toISOString(),
    };
  }

  async getPageSnapshot(
    pageToken: string,
    pageId: string,
    signal?: AbortSignal,
  ): Promise<{ followers: number }> {
    const response = await this.requestJson<{ followers_count?: number }>('getPageSnapshot', pageId, {
      token: pageToken,
      pageId,
      query: { fields: 'followers_count' },
      signal,
    });
    return { followers: numberOrZero(response.followers_count) };
  }

  async getPageInsights(
    pageToken: string,
    pageId: string,
    metrics: InternalMetric[],
    range: { since: string; until: string },
    signal?: AbortSignal,
  ): Promise<MetricPoint[]> {
    const providerMetrics = metrics.map((metric) => this.config.metricMap[metric]);
    const reverse = new Map(
      providerMetrics.map((provider, index) => [provider, metrics[index] as InternalMetric]),
    );
    const response = await this.requestJson<{
      data?: Array<{
        name?: string;
        period?: string;
        values?: Array<{ value?: unknown; end_time?: string }>;
      }>;
    }>('getPageInsights', `${pageId}/insights`, {
      token: pageToken,
      pageId,
      query: {
        metric: providerMetrics.join(','),
        period: 'day',
        since: range.since,
        until: range.until,
      },
      signal,
    });
    const points: MetricPoint[] = [];
    for (const series of response.data ?? []) {
      const metric = series.name ? reverse.get(series.name) : undefined;
      if (!metric) continue;
      const period = series.period === 'lifetime' ? 'lifetime' : 'day';
      for (const value of series.values ?? []) {
        if (typeof value.value !== 'number' || !Number.isFinite(value.value)) continue;
        points.push({
          metric,
          period,
          date: value.end_time ?? range.until,
          value: value.value,
        });
      }
    }
    return points;
  }

  async publish(
    pageToken: string,
    pageId: string,
    payload: FrozenPayload,
    signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string; permalink?: string }> {
    if (payload.type === 'video' || payload.type === 'reel' || payload.type === 'story') {
      throw new MetaApiError('FATAL', 'Loại nội dung chưa hỗ trợ trong V1');
    }
    if (payload.type === 'photo') return this.publishPhotos(pageToken, pageId, payload, signal, hooks);

    const form = new FormData();
    form.set('message', payload.message);
    if (payload.type === 'link') form.set('link', payload.link);
    const response = await this.requestJson<{ id?: string }>('publish', `${pageId}/feed`, {
      method: 'POST',
      token: pageToken,
      pageId,
      body: form,
      write: true,
      signal,
    });
    return { providerPostId: requiredId(response.id, 'publish') };
  }

  async listPublishedPosts(
    pageToken: string,
    pageId: string,
    since: string,
    until: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<PublishedPost[]> {
    const response = await this.requestJson<{
      data?: Array<{
        id?: string;
        message?: string;
        permalink_url?: string;
        created_time?: string;
        attachments?: { data?: Array<{ type?: string; media_type?: string }> };
      }>;
    }>('listPublishedPosts', `${pageId}/published_posts`, {
      token: pageToken,
      pageId,
      query: {
        fields: 'id,message,permalink_url,created_time,attachments{type,media_type}',
        since,
        until,
        limit,
      },
      signal,
    });
    return (response.data ?? [])
      .filter((post) => Boolean(post.id && post.created_time))
      .map((post) => ({
        id: post.id as string,
        message: post.message ?? null,
        createdTime: post.created_time as string,
        permalinkUrl: post.permalink_url ?? null,
        attachments: (post.attachments?.data ?? []).map((attachment) => ({
          type: attachment.type ?? 'unknown',
          mediaType: attachment.media_type ?? null,
        })),
      }));
  }

  async createComment(
    pageToken: string,
    objectId: string,
    message: string,
    signal?: AbortSignal,
  ): Promise<{ providerCommentId: string }> {
    const form = new FormData();
    form.set('message', message);
    const response = await this.requestJson<{ id?: string }>('createComment', `${objectId}/comments`, {
      method: 'POST',
      token: pageToken,
      body: form,
      write: true,
      signal,
    });
    return { providerCommentId: requiredId(response.id, 'createComment') };
  }

  private async publishPhotos(
    pageToken: string,
    pageId: string,
    payload: Extract<FrozenPayload, { type: 'photo' }>,
    signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string }> {
    if (payload.media.length === 0) throw new MetaApiError('FATAL', 'Bài ảnh không có media');
    if (!this.options.loadMedia) throw new MetaApiError('FATAL', 'Meta media loader chưa được cấu hình');

    if (payload.media.length === 1) {
      const media = await this.options.loadMedia(payload.media[0]!.storageKey);
      const form = mediaForm(media);
      form.set('message', payload.message);
      await hooks?.beforeMediaUpload?.({ storageKey: payload.media[0]!.storageKey, index: 0, total: 1 });
      const response = await this.requestJson<{ id?: string; post_id?: string }>(
        'uploadPhoto',
        `${pageId}/photos`,
        {
          method: 'POST',
          token: pageToken,
          pageId,
          body: form,
          write: true,
          timeoutMs: this.uploadTimeoutMs,
          signal,
        },
      );
      return { providerPostId: requiredId(response.post_id ?? response.id, 'uploadPhoto') };
    }

    const mediaIds: string[] = [];
    for (const [index, item] of payload.media.entries()) {
      const media = await this.options.loadMedia(item.storageKey);
      const form = mediaForm(media);
      form.set('published', 'false');
      await hooks?.beforeMediaUpload?.({ storageKey: item.storageKey, index, total: payload.media.length });
      const response = await this.requestJson<{ id?: string }>('uploadPhoto', `${pageId}/photos`, {
        method: 'POST',
        token: pageToken,
        pageId,
        body: form,
        // Unpublished upload chỉ tạo media staging, chưa tạo post. Retry sau network timeout là an toàn.
        write: false,
        timeoutMs: this.uploadTimeoutMs,
        signal,
      });
      mediaIds.push(requiredId(response.id, 'uploadPhoto'));
    }
    const form = new FormData();
    form.set('message', payload.message);
    mediaIds.forEach((id, index) => form.set(`attached_media[${index}]`, JSON.stringify({ media_fbid: id })));
    const response = await this.requestJson<{ id?: string }>('publish', `${pageId}/feed`, {
      method: 'POST',
      token: pageToken,
      pageId,
      body: form,
      write: true,
      signal,
    });
    return { providerPostId: requiredId(response.id, 'publish') };
  }

  private async requestJson<T>(op: MetaOperation, path: string, options: RequestOptions = {}): Promise<T> {
    const startedAt = Date.now();
    try {
      await this.limiter.acquire(this.config.appId, options.pageId);
    } catch (error) {
      this.logger?.info({ op, pageId: options.pageId, status: 'blocked', latencyMs: Date.now() - startedAt });
      throw error;
    }

    const url = new URL(`${GRAPH_HOST}/${this.config.graphVersion}/${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers = new Headers();
    if (options.token) headers.set('authorization', `Bearer ${options.token}`);
    const timeout = createTimeoutSignal(options.signal, options.timeoutMs ?? this.readTimeoutMs);
    let logged = false;
    try {
      const response = await this.fetchImpl(url, {
        method: options.method ?? 'GET',
        headers,
        body: options.body,
        signal: timeout.signal,
      });
      const usage = this.limiter.observe(this.config.appId, options.pageId, response.headers);
      this.logCall(op, options.pageId, response.status, startedAt, usage);
      logged = true;
      const data = (await safeJson(response)) as T & GraphErrorBody;
      if (!response.ok) {
        const code = data.error?.code;
        const subcode = data.error?.error_subcode;
        const kind = classifyGraphError({
          sent: Boolean(options.write),
          httpStatus: response.status,
          code,
          subcode,
        });
        const retryAfterMs =
          kind === 'NOT_SENT'
            ? (parseRetryAfterMs(response.headers.get('retry-after')) ?? DEFAULT_RATE_LIMIT_RETRY_MS)
            : undefined;
        if (kind === 'NOT_SENT' && retryAfterMs)
          this.limiter.penalize(this.config.appId, options.pageId, retryAfterMs);
        throw new MetaApiError(kind, graphErrorMessage(response.status, code), code, subcode, retryAfterMs);
      }
      return data as T;
    } catch (error) {
      if (error instanceof MetaApiError) throw error;
      if (!logged) this.logCall(op, options.pageId, 'network_error', startedAt);
      const kind = classifyGraphError({ sent: Boolean(options.write), networkError: true });
      throw new MetaApiError(kind, 'Meta Graph request không hoàn tất');
    } finally {
      timeout.cleanup();
    }
  }

  private logCall(
    op: MetaOperation,
    pageId: string | undefined,
    status: number | 'network_error',
    startedAt: number,
    usage?: MetaUsageSnapshot,
  ): void {
    const fields = {
      op,
      pageId,
      status,
      latencyMs: Date.now() - startedAt,
      ...(usage && (usage.app || usage.page) ? { usage } : {}),
    };
    this.logger?.info(fields);
  }
}

export function createMetaAdapter(
  env: MetaAdapterEnv = process.env,
  options: MetaAdapterOptions = {},
): MetaAdapter {
  if (!env.META_APP_ID) throw new Error('META_APP_ID bắt buộc');
  if (!env.META_APP_SECRET) throw new Error('META_APP_SECRET bắt buộc');
  return new GraphMetaAdapter(
    {
      ...DEFAULT_META_CONFIG,
      graphVersion: env.META_GRAPH_VERSION ?? DEFAULT_META_CONFIG.graphVersion,
      appId: env.META_APP_ID,
      appSecret: env.META_APP_SECRET,
    },
    options,
  );
}

function mediaForm(media: LoadedMetaMedia): FormData {
  const form = new FormData();
  const bytes = new Uint8Array(media.data);
  const blob = new Blob([bytes], { type: media.contentType ?? 'application/octet-stream' });
  form.set('source', blob, media.filename ?? 'upload.bin');
  return form;
}

function createTimeoutSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function parseRetryAfterMs(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  return undefined;
}

function graphErrorMessage(status: number, code?: number): string {
  return code === undefined ? `Meta Graph HTTP ${status}` : `Meta Graph lỗi code ${code}`;
}

function requiredId(value: string | undefined, op: MetaOperation): string {
  if (!value) throw new MetaApiError('FATAL', `Meta Graph ${op} thiếu id trong response`);
  return value;
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
