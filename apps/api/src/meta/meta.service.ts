import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  FacebookPageRepository,
  MetaConnectionRepository,
  withTenantTx,
  type FacebookPage,
  type MetaConnection,
} from '@phobo/database';
import {
  MetaApiError,
  capabilitiesFromTasks,
  metaErrorLogFields,
  type ManagedPage,
  type MetaAdapter,
  type PageCapabilities,
} from '@phobo/meta-adapter';
import { AppError, ErrorCodes, tenantContext, type TenantContext } from '@phobo/shared';
import { randomBytes } from 'node:crypto';
import { AuditService, type AuditRequestMeta } from '../audit/audit.service.js';
import { getConfig } from '../config.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { META_ADAPTER } from './meta.tokens.js';
import { MetaStateStore, type OAuthStateRecord } from './meta-state.store.js';
import { markConnectionNeedsReconnect } from './connection-health.js';

interface AvailablePageDto {
  providerPageId: string;
  name: string;
  category: string | null;
  pictureUrl: string | null;
  tasks: string[];
  imported: boolean;
}

interface CachedPageList {
  data: Array<Omit<AvailablePageDto, 'imported'>>;
  nextCursor: string | null;
}

interface ImportPrepared {
  page: ManagedPage;
  capabilities: PageCapabilities;
}

@Injectable()
export class MetaService {
  private readonly logger = new Logger(MetaService.name);
  constructor(
    @Inject(META_ADAPTER) private readonly adapter: MetaAdapter,
    @Inject(MetaStateStore) private readonly state: MetaStateStore,
    @Inject(SecretsService) private readonly secrets: SecretsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async start(ctx: TenantContext) {
    if (!ctx.userId) throw new AppError(ErrorCodes.UNAUTHENTICATED, 'Thiếu user trong phiên', 401);
    const cfg = getConfig();
    const state = randomBytes(32).toString('base64url');
    const ttlSec = cfg.META_OAUTH_STATE_TTL_SEC;
    const record: OAuthStateRecord = {
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      expiresAt: Date.now() + ttlSec * 1000,
    };
    await this.state.putOAuthState(state, record, ttlSec);
    return {
      state,
      ttlSec,
      url: this.adapter.buildAuthorizeUrl(state, cfg.META_REDIRECT_URI, parseScopes(cfg.META_SCOPES)),
    };
  }

  async callback(
    code: string,
    state: string,
    cookieState: string | undefined,
    requestMeta: AuditRequestMeta,
  ) {
    if (!cookieState || cookieState !== state) throw invalidState();
    const record = await this.state.consumeOAuthState(state);
    if (!record) throw invalidState();
    const ctx = tenantContext(record.organizationId, record.userId, requestMeta.requestId);
    const cfg = getConfig();
    const exchanged = await this.callMeta(() =>
      this.adapter.exchangeCode(code, cfg.META_REDIRECT_URI, AbortSignal.timeout(8_000)),
    );
    const row = await withTenantTx(ctx, async (tx) => {
      const connections = new MetaConnectionRepository(ctx, tx);
      const existing = await connections.findByProviderUserId(exchanged.providerUserId);
      let connection: MetaConnection;
      if (existing) {
        const sealed = this.secrets.seal(
          exchanged.userToken,
          'meta_connections:' + existing.id + ':user_token',
        );
        connection =
          (await connections.update(existing.id, {
            connectedByUserId: record.userId,
            providerAppId: cfg.META_APP_ID ?? 'fake-app',
            userTokenEnc: sealed,
            tokenExpiresAt: exchanged.expiresAt ? new Date(exchanged.expiresAt) : null,
            grantedScopes: exchanged.scopes,
            status: 'active',
            lastCheckedAt: new Date(),
            lastError: null,
          })) ?? existing;
      } else {
        const created = await connections.create({
          connectedByUserId: record.userId,
          providerUserId: exchanged.providerUserId,
          providerAppId: cfg.META_APP_ID ?? 'fake-app',
          userTokenEnc: '',
          tokenExpiresAt: exchanged.expiresAt ? new Date(exchanged.expiresAt) : null,
          grantedScopes: exchanged.scopes,
          status: 'active',
          lastCheckedAt: new Date(),
        });
        connection =
          (await connections.update(created.id, {
            userTokenEnc: this.secrets.seal(
              exchanged.userToken,
              'meta_connections:' + created.id + ':user_token',
            ),
          })) ?? created;
      }
      await this.audit.record(
        ctx,
        'meta.connect',
        {
          targetId: connection.id,
          payload: {
            providerUserId: exchanged.providerUserId,
            scopes: exchanged.scopes,
          },
        },
        requestMeta,
        tx,
      );
      return connection;
    });
    await this.state.clearPageCache(row.id);
    return row;
  }

  async list(ctx: TenantContext) {
    const rows = await new MetaConnectionRepository(ctx).listNewest();
    return { data: rows.map(connectionDto) };
  }

  async revoke(ctx: TenantContext, id: string, requestMeta: AuditRequestMeta) {
    await withTenantTx(ctx, async (tx) => {
      const connections = new MetaConnectionRepository(ctx, tx);
      const pages = new FacebookPageRepository(ctx, tx);
      const row = await connections.findById(id);
      if (!row) throw notFound();
      await connections.update(id, {
        status: 'revoked',
        userTokenEnc: '',
        lastCheckedAt: new Date(),
        lastError: null,
      });
      await pages.updateForConnection(id, { status: 'disconnected' });
      await this.audit.record(
        ctx,
        'meta.revoke',
        { targetId: id, payload: { connectionId: id } },
        requestMeta,
        tx,
      );
    });
    await this.state.clearPageCache(id);
    return { ok: true };
  }

  async availablePages(ctx: TenantContext, id: string, cursor?: string) {
    const connection = await this.connection(ctx, id);
    if (connection.status !== 'active') throw reconnectRequired();
    let cached = (await this.state.getPageCache(id, cursor)) as CachedPageList | null;
    if (!cached) {
      const userToken = await this.revealConnectionToken(ctx, connection, 'meta.list_pages');
      const result = await this.callMeta(() =>
        this.adapter.listManagedPages(userToken, cursor, AbortSignal.timeout(8_000)),
      );
      cached = {
        data: result.pages.map((page) => ({
          providerPageId: page.id,
          name: page.name,
          category: page.category,
          pictureUrl: page.pictureUrl,
          tasks: [...page.tasks],
        })),
        nextCursor: result.next ?? null,
      };
      await this.state.setPageCache(id, cursor, cached);
    }
    const imported = new Set(
      await new FacebookPageRepository(ctx).findImportedProviderIds(
        cached.data.map((page) => page.providerPageId),
      ),
    );
    return {
      data: cached.data.map((page) => ({ ...page, imported: imported.has(page.providerPageId) })),
      next_cursor: cached.nextCursor,
    };
  }

  async importPages(
    ctx: TenantContext,
    connectionId: string,
    pageIds: string[],
    requestMeta: AuditRequestMeta,
  ) {
    const connection = await this.connection(ctx, connectionId);
    if (connection.status !== 'active') throw reconnectRequired();
    const userToken = await this.revealConnectionToken(ctx, connection, 'meta.import');
    const selected = await this.fetchSelectedPages(userToken, new Set(pageIds));
    if (selected.size !== pageIds.length) {
      throw new AppError(ErrorCodes.VALIDATION, 'Có Page không thuộc tài khoản Meta đã kết nối', 400);
    }
    const prepared = await mapWithConcurrency(pageIds, 5, async (pageId): Promise<ImportPrepared> => {
      const page = selected.get(pageId)!;
      const capabilities = capabilitiesFromTasks(page.tasks);
      return { page, capabilities };
    });

    const imported = await withTenantTx(ctx, async (tx) => {
      const pages = new FacebookPageRepository(ctx, tx);
      const rows: FacebookPage[] = [];
      for (const item of prepared) {
        const existing = await pages.findByProviderPageId(item.page.id);
        if (existing) {
          const updated = await pages.update(existing.id, {
            metaConnectionId: connectionId,
            name: item.page.name,
            category: item.page.category,
            pictureUrl: item.page.pictureUrl,
            pageTokenEnc: this.secrets.seal(
              item.page.pageToken,
              'facebook_pages:' + existing.id + ':page_token',
            ),
            tasks: [...item.page.tasks],
            capabilities: item.capabilities,
            capabilityCheckedAt: new Date(item.capabilities.checkedAt),
            status: 'active',
            importedAt: new Date(),
          });
          if (updated) rows.push(updated);
          continue;
        }
        const created = await pages.create({
          metaConnectionId: connectionId,
          providerPageId: item.page.id,
          name: item.page.name,
          category: item.page.category,
          pictureUrl: item.page.pictureUrl,
          pageTokenEnc: '',
          tasks: [...item.page.tasks],
          capabilities: item.capabilities,
          capabilityCheckedAt: new Date(item.capabilities.checkedAt),
          status: 'active',
          importedAt: new Date(),
        });
        const updated = await pages.update(created.id, {
          pageTokenEnc: this.secrets.seal(
            item.page.pageToken,
            'facebook_pages:' + created.id + ':page_token',
          ),
        });
        rows.push(updated ?? created);
      }
      await this.audit.record(
        ctx,
        'page.import',
        {
          targetId: rows[0]?.id ?? null,
          payload: { count: rows.length, providerPageIds: pageIds },
        },
        requestMeta,
        tx,
      );
      return rows;
    });
    await this.state.clearPageCache(connectionId);
    return { data: imported.map(pageDto), count: imported.length };
  }

  async refreshCapabilities(ctx: TenantContext, connectionId: string) {
    const connection = await this.connection(ctx, connectionId);
    if (connection.status === 'needs_reconnect') return { ok: true, needs_reconnect: true };
    if (connection.status !== 'active') throw reconnectRequired();
    const pages = await new FacebookPageRepository(ctx).listForConnection(connectionId);
    const userToken = await this.revealConnectionToken(ctx, connection, 'meta.refresh_capabilities');
    let selected = new Map<string, ManagedPage>();
    let fetchFailure: MetaApiError | undefined;
    try {
      selected = await this.fetchSelectedPages(
        userToken,
        new Set(pages.map((page) => page.providerPageId)),
        true,
      );
    } catch (error) {
      if (!(error instanceof MetaApiError) || (error.code !== 190 && error.kind !== 'PERMISSION')) {
        throw mapMetaError(error);
      }
      fetchFailure = error;
    }
    const updates: Array<{
      page: FacebookPage;
      capabilities?: PageCapabilities;
      status: 'active' | 'limited' | 'disconnected';
      reconnectError?: string;
    }> = [];
    let needsReconnect = false;
    for (const page of pages) {
      try {
        if (fetchFailure) throw fetchFailure;
        const managed = selected.get(page.providerPageId);
        if (!managed) {
          needsReconnect = true;
          updates.push({ page, status: 'limited', reconnectError: 'page_missing' });
          continue;
        }
        const capabilities = capabilitiesFromTasks(managed.tasks);
        updates.push({ page, capabilities, status: 'active' });
      } catch (error) {
        if (error instanceof MetaApiError && error.code === 190) {
          needsReconnect = true;
          updates.push({ page, status: 'disconnected', reconnectError: 'token_190' });
          continue;
        }
        if (error instanceof MetaApiError && error.kind === 'PERMISSION') {
          needsReconnect = true;
          updates.push({ page, status: 'limited', reconnectError: 'permission' });
          continue;
        }
        throw mapMetaError(error);
      }
    }

    await withTenantTx(ctx, async (tx) => {
      const pageRepo = new FacebookPageRepository(ctx, tx);
      for (const update of updates) {
        if (update.reconnectError) {
          await markConnectionNeedsReconnect(ctx, tx, connectionId, {
            pageId: update.page.id,
            pageStatus: update.status as 'limited' | 'disconnected',
            lastError: update.reconnectError,
          });
          continue;
        }
        await pageRepo.update(update.page.id, {
          status: update.status,
          capabilityCheckedAt: new Date(),
          ...(update.capabilities ? { capabilities: update.capabilities } : {}),
        });
      }
      if (!needsReconnect) {
        await new MetaConnectionRepository(ctx, tx).update(connectionId, {
          status: 'active',
          lastCheckedAt: new Date(),
          lastError: null,
        });
      }
    });
    return { ok: true, needs_reconnect: needsReconnect };
  }

  private async connection(ctx: TenantContext, id: string): Promise<MetaConnection> {
    const row = await new MetaConnectionRepository(ctx).findById(id);
    if (!row) throw notFound();
    return row;
  }

  private revealConnectionToken(
    ctx: TenantContext,
    connection: MetaConnection,
    capability: string,
  ): Promise<string> {
    if (!connection.userTokenEnc) throw reconnectRequired();
    return this.secrets.reveal(ctx, connection.userTokenEnc, {
      capability,
      resourceType: 'meta_connections',
      resourceId: connection.id,
      aadField: 'user_token',
    });
  }

  private async fetchSelectedPages(
    userToken: string,
    wanted: Set<string>,
    preserveMetaError = false,
  ): Promise<Map<string, ManagedPage>> {
    const found = new Map<string, ManagedPage>();
    if (wanted.size === 0) return found;
    let cursor: string | undefined;
    for (let pageNo = 0; pageNo < 100; pageNo++) {
      const result = await this.callMeta(
        () => this.adapter.listManagedPages(userToken, cursor, AbortSignal.timeout(8_000)),
        preserveMetaError,
      );
      for (const page of result.pages) {
        if (wanted.has(page.id)) found.set(page.id, page);
      }
      if (found.size === wanted.size || !result.next) break;
      cursor = result.next;
    }
    return found;
  }

  private async callMeta<T>(fn: () => Promise<T>, preserveMetaError = false): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof MetaApiError) {
        this.logger.warn(metaErrorLogFields(error, 'meta.service'));
        if (preserveMetaError) throw error;
      }
      throw mapMetaError(error);
    }
  }
}

export async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency must be >= 1');
  const results = new Array<R>(values.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= values.length) return;
      results[index] = await mapper(values[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

function connectionDto(row: MetaConnection) {
  return {
    id: row.id,
    provider_user_id: row.providerUserId,
    provider_app_id: row.providerAppId,
    granted_scopes: row.grantedScopes,
    token_expires_at: row.tokenExpiresAt,
    status: row.status,
    last_checked_at: row.lastCheckedAt,
    last_error: row.lastError,
    created_at: row.createdAt,
  };
}

function pageDto(row: FacebookPage) {
  return {
    id: row.id,
    providerPageId: row.providerPageId,
    name: row.name,
    category: row.category,
    pictureUrl: row.pictureUrl,
    tasks: row.tasks,
    capabilities: row.capabilities,
    status: row.status,
  };
}

function parseScopes(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

function invalidState(): AppError {
  return new AppError(ErrorCodes.VALIDATION, 'OAuth state không hợp lệ hoặc đã hết hạn', 400);
}

function notFound(): AppError {
  return new AppError(ErrorCodes.NOT_FOUND, 'Không tìm thấy kết nối Meta', 404);
}

function reconnectRequired(): AppError {
  return new AppError(ErrorCodes.META_PERMISSION, 'Kết nối Meta cần được kết nối lại', 502);
}

function mapMetaError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof MetaApiError) {
    if (error.kind === 'PERMISSION') {
      return new AppError(ErrorCodes.META_PERMISSION, 'Meta từ chối quyền truy cập', 502);
    }
    if (error.kind === 'NOT_SENT' || error.kind === 'SENT_UNKNOWN') {
      return new AppError(ErrorCodes.META_UNAVAILABLE, 'Meta tạm thời không khả dụng', 503);
    }
  }
  return new AppError(ErrorCodes.META_UNAVAILABLE, 'Không thể hoàn tất yêu cầu với Meta', 502);
}
