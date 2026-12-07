import type { Readable } from 'node:stream';
import { redactString } from '@phobo/shared';

export interface MetaAdapterConfig {
  /** Graph API version — cấu hình, không rải trong code nghiệp vụ (OQ-009). */
  graphVersion: string;
  appId: string;
  appSecret: string;
  /** Map metric nội bộ → tên metric của provider. */
  metricMap: Record<InternalMetric, string>;
  requiredPermissions: Record<Capability, readonly string[]>;
}

export type InternalMetric = 'followers_count' | 'post_engagements' | 'media_views' | 'media_views_unique';
export type Capability = 'read_pages' | 'read_insights' | 'publish' | 'manage_engagement';

export const DEFAULT_META_CONFIG: Omit<MetaAdapterConfig, 'appId' | 'appSecret'> = {
  graphVersion: 'v26.0',
  metricMap: {
    followers_count: 'followers_count',
    post_engagements: 'page_post_engagements',
    media_views: 'page_media_view',
    media_views_unique: 'page_total_media_view_unique',
  },
  requiredPermissions: {
    read_pages: ['pages_show_list'],
    read_insights: ['pages_read_engagement', 'read_insights'],
    publish: ['pages_manage_posts', 'pages_read_engagement'],
    manage_engagement: ['pages_manage_engagement', 'pages_read_user_content'],
  },
};

export type MetaErrorKind = 'NOT_SENT' | 'SENT_UNKNOWN' | 'PERMISSION' | 'FATAL';

export class MetaApiError extends Error {
  constructor(
    public readonly kind: MetaErrorKind,
    message: string,
    public readonly code?: number,
    public readonly subcode?: number,
    public readonly retryAfterMs?: number,
    public readonly details?: {
      operation?: MetaOperation;
      httpStatus?: number;
      type?: string;
      fbtrace_id?: string;
      metaMessage?: string;
    },
  ) {
    super(message);
    this.name = 'MetaApiError';
  }
}

/** Safe structured record for API/worker logs; never serialize the original error object. */
export function metaErrorLogFields(error: MetaApiError, fallbackOperation: string) {
  return {
    operation: error.details?.operation ?? fallbackOperation,
    httpStatus: error.details?.httpStatus,
    code: error.code,
    error_subcode: error.subcode,
    type: error.details?.type ? redactString(error.details.type) : undefined,
    fbtrace_id: error.details?.fbtrace_id ? redactString(error.details.fbtrace_id) : undefined,
    message: redactString(error.details?.metaMessage ?? error.message),
  };
}

/** Page tasks belong to the /me/accounts edge, never to a Page node. */
export function capabilitiesFromTasks(tasks: readonly string[]): PageCapabilities {
  const assigned = new Set(tasks);
  return {
    canPublish: assigned.has('CREATE_CONTENT'),
    canManageEngagement: assigned.has('MODERATE'),
    canReadInsights: assigned.has('ANALYZE'),
    checkedAt: new Date().toISOString(),
  };
}

/** Phân loại lỗi theo ARCHITECTURE-v0.2 §6. Dùng chung cho mọi call để state machine quyết định retry/reconcile. */
export function classifyGraphError(input: {
  sent: boolean;
  httpStatus?: number;
  code?: number;
  subcode?: number;
  networkError?: boolean;
}): MetaErrorKind {
  if (input.networkError && !input.sent) return 'NOT_SENT';
  if (input.networkError && input.sent) return 'SENT_UNKNOWN';
  const code = input.code ?? 0;
  if ([190, 10, 200, 299].includes(code) || (code >= 200 && code <= 299)) return 'PERMISSION';
  if ([4, 17, 32, 613, 80001, 80004].includes(code) || input.httpStatus === 429) return 'NOT_SENT';
  if (input.httpStatus !== undefined && input.httpStatus >= 500)
    return input.sent ? 'SENT_UNKNOWN' : 'NOT_SENT';
  if (input.httpStatus !== undefined && input.httpStatus >= 400) return 'FATAL';
  return 'FATAL';
}

export interface ManagedPage {
  id: string;
  name: string;
  category: string | null;
  tasks: readonly string[];
  pageToken: string;
  pictureUrl: string | null;
}

export interface PageCapabilities {
  canPublish: boolean;
  canReadInsights: boolean;
  canManageEngagement: boolean;
  checkedAt: string;
}

export interface MetricPoint {
  metric: InternalMetric;
  period: 'day' | 'lifetime';
  date: string;
  value: number;
}

export type FrozenPayload =
  | { type: 'text'; message: string }
  | { type: 'link'; message: string; link: string }
  | { type: 'photo'; message: string; media: { storageKey: string; sha256: string }[] }
  | { type: 'video' | 'reel' | 'story'; message: string; media: { storageKey: string; sha256: string } };

export interface PublishedPost {
  id: string;
  message: string | null;
  createdTime: string;
  permalinkUrl: string | null;
  attachments: { type: string; mediaType: string | null }[];
}

export type MetaOperation =
  | 'exchangeCode'
  | 'exchangeLongLivedToken'
  | 'listScopes'
  | 'getUserProfile'
  | 'listManagedPages'
  | 'checkCapabilities'
  | 'getPageSnapshot'
  | 'getPageInsights'
  | 'publish'
  | 'uploadPhoto'
  | 'uploadVideo'
  | 'getPostPermalink'
  | 'listPublishedPosts'
  | 'createComment';

export interface MetaUsageValue {
  callCount: number;
  totalTime: number;
  totalCpuTime: number;
}

export interface MetaUsageSnapshot {
  app?: MetaUsageValue;
  page?: MetaUsageValue;
}

export interface MetaAdapterLogger {
  info(fields: {
    op: MetaOperation;
    pageId?: string;
    status: number | 'network_error' | 'blocked';
    latencyMs: number;
    usage?: MetaUsageSnapshot;
  }): void;
  warn?(fields: { operation: 'getPageInsights'; metric: string; code: number; fbtrace_id?: string }): void;
}

export interface MetaRateLimiter {
  acquire(appId: string, pageId?: string): Promise<void>;
  observe(appId: string, pageId: string | undefined, headers: Headers): MetaUsageSnapshot;
  penalize(appId: string, pageId: string | undefined, retryAfterMs: number): void;
}

export interface LoadedMetaMedia {
  data: Uint8Array;
  contentType?: string;
  filename?: string;
}

export interface OpenMetaMedia {
  size: number;
  contentType: string;
  filename: string;
  stream(): Readable;
  /** Reads [start, end), never the complete source for a large video. */
  slice(start: number, end: number): Promise<Buffer>;
}

export interface MetaAdapterOptions {
  fetch?: typeof globalThis.fetch;
  logger?: MetaAdapterLogger;
  limiter?: MetaRateLimiter;
  loadMedia?: (storageKey: string) => Promise<LoadedMetaMedia>;
  openMedia?: (storageKey: string) => Promise<OpenMetaMedia>;
  readTimeoutMs?: number;
  uploadTimeoutMs?: number;
}

export interface PublishHooks {
  /** Called immediately before each provider photo upload begins. */
  beforeMediaUpload?(input: { storageKey: string; index: number; total: number }): Promise<void>;
}

export interface MetaAdapter {
  buildAuthorizeUrl(state: string, redirectUri: string, scopes: readonly string[]): string;
  exchangeCode(
    code: string,
    redirectUri: string,
    signal?: AbortSignal,
  ): Promise<{
    providerUserId: string;
    userToken: string;
    expiresAt: string | null;
    scopes: string[];
  }>;
  listManagedPages(
    userToken: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<{ pages: ManagedPage[]; next?: string }>;
  checkCapabilities(userToken: string, pageId: string, signal?: AbortSignal): Promise<PageCapabilities>;
  getPageSnapshot(pageToken: string, pageId: string, signal?: AbortSignal): Promise<{ followers: number }>;
  getPageInsights(
    pageToken: string,
    pageId: string,
    metrics: InternalMetric[],
    range: { since: string; until: string },
    signal?: AbortSignal,
    onMetricRejected?: (metric: InternalMetric) => void,
  ): Promise<MetricPoint[]>;
  publish(
    pageToken: string,
    pageId: string,
    payload: FrozenPayload,
    signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string; permalink?: string }>;
  getPostPermalink(
    pageToken: string,
    postId: string,
    signal?: AbortSignal,
  ): Promise<{ permalink: string | null; videoStatus: 'processing' | 'ready' | 'error' | null }>;
  listPublishedPosts(
    pageToken: string,
    pageId: string,
    since: string,
    until: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<PublishedPost[]>;
  createComment(
    pageToken: string,
    objectId: string,
    message: string,
    signal?: AbortSignal,
  ): Promise<{ providerCommentId: string }>;
}
