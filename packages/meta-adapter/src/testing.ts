import {
  MetaApiError,
  capabilitiesFromTasks,
  type FrozenPayload,
  type InternalMetric,
  type ManagedPage,
  type MetaAdapter,
  type MetaErrorKind,
  type MetaOperation,
  type MetricPoint,
  type PageCapabilities,
  type PublishHooks,
  type PublishedPost,
} from './core.js';

export interface FakeMetaPageInput {
  id: string;
  name: string;
  category?: string | null;
  tasks?: readonly string[];
  pageToken?: string;
  pictureUrl?: string | null;
  followers?: number;
  capabilities?: Partial<Omit<PageCapabilities, 'checkedAt'>>;
  insights?: MetricPoint[];
  publishedPosts?: PublishedPost[];
}

interface FakeMetaPageState {
  page: ManagedPage;
  followers: number;
  capabilities: PageCapabilities;
  insights: MetricPoint[];
  publishedPosts: PublishedPost[];
}

export interface FakeMetaAdapterOptions {
  pageSize?: number;
  now?: () => Date;
  providerUserId?: string;
  scopes?: string[];
  expiresAt?: string | null;
  uploadChunkBytes?: number;
}

export interface FakeUpload {
  type: 'video' | 'reel' | 'story';
  storageKey: string;
  chunks: number;
  phase: 'complete' | 'photo_stories';
}

export class FakeMetaAdapter implements MetaAdapter {
  readonly uploads: FakeUpload[] = [];
  private readonly uploadChunkBytes: number;
  private readonly postStatuses = new Map<
    string,
    { permalink: string | null; videoStatus: 'processing' | 'ready' | 'error' | null }
  >();
  private readonly pages = new Map<string, FakeMetaPageState>();
  private readonly failures = new Map<MetaOperation, MetaApiError[]>();
  private readonly counts = new Map<MetaOperation, number>();
  private postSequence = 0;
  private commentSequence = 0;
  private readonly pageSize: number;
  private readonly now: () => Date;
  private readonly providerUserId: string;
  private readonly scopes: string[];
  private readonly expiresAt: string | null | undefined;

  constructor(options: FakeMetaAdapterOptions = {}) {
    this.uploadChunkBytes = Math.max(1, options.uploadChunkBytes ?? 4 * 1024 * 1024);
    this.pageSize = Math.max(1, options.pageSize ?? 100);
    this.now = options.now ?? (() => new Date());
    this.providerUserId = options.providerUserId ?? 'fake-provider-user';
    this.scopes = options.scopes ?? ['pages_show_list'];
    this.expiresAt = options.expiresAt;
  }

  addPage(input: FakeMetaPageInput): ManagedPage {
    const page: ManagedPage = {
      id: input.id,
      name: input.name,
      category: input.category ?? null,
      tasks: input.tasks ?? ['CREATE_CONTENT', 'MODERATE', 'ANALYZE'],
      pageToken: input.pageToken ?? `fake-page-token-${input.id}`,
      pictureUrl: input.pictureUrl ?? null,
    };
    this.pages.set(input.id, {
      page,
      followers: input.followers ?? 0,
      capabilities: {
        canPublish: input.capabilities?.canPublish ?? page.tasks.includes('CREATE_CONTENT'),
        canManageEngagement: input.capabilities?.canManageEngagement ?? page.tasks.includes('MODERATE'),
        canReadInsights: input.capabilities?.canReadInsights ?? page.tasks.includes('ANALYZE'),
        checkedAt: this.now().toISOString(),
      },
      insights: [...(input.insights ?? [])],
      publishedPosts: [...(input.publishedPosts ?? [])],
    });
    return page;
  }

  failNext(
    op: MetaOperation,
    kind: MetaErrorKind,
    retryAfterMs?: number,
    code?: number,
    subcode?: number,
  ): void {
    const queue = this.failures.get(op) ?? [];
    queue.push(new MetaApiError(kind, 'FakeMetaAdapter ' + op + ' failure', code, subcode, retryAfterMs));
    this.failures.set(op, queue);
  }

  callCount(op: MetaOperation): number {
    return this.counts.get(op) ?? 0;
  }

  buildAuthorizeUrl(state: string, redirectUri: string, scopes: readonly string[]): string {
    const url = new URL('https://www.facebook.com/v26.0/dialog/oauth');
    url.searchParams.set('client_id', 'fake-app');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('scope', scopes.join(','));
    return url.toString();
  }

  async exchangeCode(
    _code: string,
    _redirectUri: string,
    _signal?: AbortSignal,
  ): Promise<{
    providerUserId: string;
    userToken: string;
    expiresAt: string | null;
    scopes: string[];
  }> {
    this.before('exchangeCode');
    return {
      providerUserId: this.providerUserId,
      userToken: 'fake-user-token',
      expiresAt:
        this.expiresAt === undefined
          ? new Date(this.now().getTime() + 60 * 24 * 60 * 60 * 1000).toISOString()
          : this.expiresAt,
      scopes: [...this.scopes],
    };
  }

  async listManagedPages(
    _userToken: string,
    cursor?: string,
    _signal?: AbortSignal,
  ): Promise<{ pages: ManagedPage[]; next?: string }> {
    this.before('listManagedPages');
    const all = [...this.pages.values()].map((item) => item.page);
    const start = decodeCursor(cursor);
    const pages = all.slice(start, start + this.pageSize);
    const nextIndex = start + pages.length;
    return nextIndex < all.length ? { pages, next: encodeCursor(nextIndex) } : { pages };
  }

  async checkCapabilities(
    _userToken: string,
    pageIdOrSignal?: string | AbortSignal,
    _signal?: AbortSignal,
  ): Promise<PageCapabilities> {
    this.before('checkCapabilities');
    const pageId = typeof pageIdOrSignal === 'string' ? pageIdOrSignal : this.pageByToken(_userToken).page.id;
    return capabilitiesFromTasks(this.pageById(pageId).page.tasks);
  }

  async getPageSnapshot(
    _pageToken: string,
    pageId: string,
    _signal?: AbortSignal,
  ): Promise<{ followers: number }> {
    this.before('getPageSnapshot');
    return { followers: this.pageById(pageId).followers };
  }

  async getPageInsights(
    _pageToken: string,
    pageId: string,
    metrics: InternalMetric[],
    range: { since: string; until: string },
    _signal?: AbortSignal,
  ): Promise<MetricPoint[]> {
    this.before('getPageInsights');
    return this.pageById(pageId).insights.filter(
      (point) => metrics.includes(point.metric) && point.date >= range.since && point.date <= range.until,
    );
  }

  async publish(
    _pageToken: string,
    pageId: string,
    payload: FrozenPayload,
    _signal?: AbortSignal,
    hooks?: PublishHooks,
  ): Promise<{ providerPostId: string; permalink?: string }> {
    this.before('publish');
    if (payload.type === 'video' || payload.type === 'reel' || payload.type === 'story') {
      const bytes = Number.parseInt(payload.media.sha256.match(/^fake-size:(\d+)$/)?.[1] ?? '', 10);
      const isStoryImage = payload.type === 'story' && /\.(png|jpe?g|webp)$/i.test(payload.media.storageKey);
      const chunks = isStoryImage
        ? 1
        : Math.max(
            1,
            Math.ceil((Number.isFinite(bytes) ? bytes : this.uploadChunkBytes) / this.uploadChunkBytes),
          );
      for (let index = 0; index < chunks; index++) {
        await hooks?.beforeMediaUpload?.({ storageKey: payload.media.storageKey, index, total: chunks });
      }
      this.uploads.push({
        type: payload.type,
        storageKey: payload.media.storageKey,
        chunks,
        phase: isStoryImage ? 'photo_stories' : 'complete',
      });
    }
    if (payload.type === 'photo') {
      for (const [index, media] of payload.media.entries()) {
        await hooks?.beforeMediaUpload?.({
          storageKey: media.storageKey,
          index,
          total: payload.media.length,
        });
      }
    }
    const state = this.pageById(pageId);
    const id = `${pageId}_${++this.postSequence}`;
    state.publishedPosts.unshift({
      id,
      message: payload.message || null,
      createdTime: this.now().toISOString(),
      permalinkUrl:
        payload.type === 'video' || payload.type === 'reel' || payload.type === 'story'
          ? null
          : `https://www.facebook.com/${id}`,
      attachments:
        payload.type === 'photo'
          ? [{ type: 'photo', mediaType: 'photo' }]
          : payload.type === 'video' || payload.type === 'reel' || payload.type === 'story'
            ? [{ type: payload.type, mediaType: payload.type }]
            : [],
    });
    if (payload.type === 'video' || payload.type === 'reel' || payload.type === 'story') {
      this.postStatuses.set(id, { permalink: null, videoStatus: 'processing' });
      return { providerPostId: id };
    }
    return { providerPostId: id, permalink: `https://www.facebook.com/${id}` };
  }

  setPostStatus(
    postId: string,
    value: { permalink: string | null; videoStatus: 'processing' | 'ready' | 'error' | null },
  ): void {
    this.postStatuses.set(postId, value);
  }

  async getPostPermalink(
    _pageToken: string,
    postId: string,
    _signal?: AbortSignal,
  ): Promise<{ permalink: string | null; videoStatus: 'processing' | 'ready' | 'error' | null }> {
    this.before('getPostPermalink');
    return this.postStatuses.get(postId) ?? { permalink: null, videoStatus: null };
  }

  async listPublishedPosts(
    _pageToken: string,
    pageId: string,
    since: string,
    until: string,
    limit: number,
    _signal?: AbortSignal,
  ): Promise<PublishedPost[]> {
    this.before('listPublishedPosts');
    return this.pageById(pageId)
      .publishedPosts.filter((post) => post.createdTime >= since && post.createdTime <= until)
      .slice(0, limit);
  }

  async createComment(
    _pageToken: string,
    objectId: string,
    _message: string,
    _signal?: AbortSignal,
  ): Promise<{ providerCommentId: string }> {
    this.before('createComment');
    return { providerCommentId: `${objectId}_comment_${++this.commentSequence}` };
  }

  private before(op: MetaOperation): void {
    this.counts.set(op, this.callCount(op) + 1);
    const queue = this.failures.get(op);
    const failure = queue?.shift();
    if (queue?.length === 0) this.failures.delete(op);
    if (failure) throw failure;
  }

  private pageById(pageId: string): FakeMetaPageState {
    const state = this.pages.get(pageId);
    if (!state) throw new MetaApiError('FATAL', 'Fake page không tồn tại');
    return state;
  }

  private pageByToken(pageToken: string): FakeMetaPageState {
    const state = [...this.pages.values()].find((item) => item.page.pageToken === pageToken);
    if (!state) throw new MetaApiError('PERMISSION', 'Fake page token không hợp lệ', 190);
    return state;
  }
}

function encodeCursor(index: number): string {
  return `fake:${index}`;
}

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const match = /^fake:(\d+)$/.exec(cursor);
  if (!match) return 0;
  return Number(match[1]);
}
