import { Inject, Injectable } from '@nestjs/common';
import {
  DomainEventRepository,
  createTenantClient,
  withTenantTx,
  type FacebookPage,
  type MetaConnection,
} from '@phobo/database';
import { MetaApiError, type ManagedPage, type MetaAdapter, type PageCapabilities } from '@phobo/meta-adapter';
import { AppError, ErrorCodes, tenantContext, type TenantContext } from '@phobo/shared';
import { randomBytes } from 'node:crypto';
import { AuditService, type AuditRequestMeta } from '../audit/audit.service.js';
import { getConfig } from '../config.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { META_ADAPTER } from './meta.tokens.js';
import { MetaStateStore, type OAuthStateRecord } from './meta-state.store.js';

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
      const existing = await tx.metaConnection.findFirst({
        where: { providerUserId: exchanged.providerUserId },
      });
      let connection: MetaConnection;
      if (existing) {
        const sealed = this.secrets.seal(
          exchanged.userToken,
          'meta_connections:' + existing.id + ':user_token',
        );
        connection = await tx.metaConnection.update({
          where: { id: existing.id },
          data: {
            connectedByUserId: record.userId,
            providerAppId: cfg.META_APP_ID ?? 'fake-app',
            userTokenEnc: sealed,
            tokenExpiresAt: exchanged.expiresAt ? new Date(exchanged.expiresAt) : null,
            grantedScopes: exchanged.scopes,
            status: 'active',
            lastCheckedAt: new Date(),
            lastError: null,
          },
        });
      } else {
        const created = await tx.metaConnection.create({
          data: {
            organizationId: ctx.organizationId,
            connectedByUserId: record.userId,
            providerUserId: exchanged.providerUserId,
            providerAppId: cfg.META_APP_ID ?? 'fake-app',
            userTokenEnc: '',
            tokenExpiresAt: exchanged.expiresAt ? new Date(exchanged.expiresAt) : null,
            grantedScopes: exchanged.scopes,
            status: 'active',
            lastCheckedAt: new Date(),
          },
        });
        connection = await tx.metaConnection.update({
          where: { id: created.id },
          data: {
            userTokenEnc: this.secrets.seal(
              exchanged.userToken,
              'meta_connections:' + created.id + ':user_token',
            ),
          },
        });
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
    const rows = await createTenantClient(ctx).metaConnection.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return { data: rows.map(connectionDto) };
  }

  async revoke(ctx: TenantContext, id: string, requestMeta: AuditRequestMeta) {
    await withTenantTx(ctx, async (tx) => {
      const row = await tx.metaConnection.findFirst({ where: { id } });
      if (!row) throw notFound();
      await tx.metaConnection.update({
        where: { id },
        data: { status: 'revoked', userTokenEnc: '', lastCheckedAt: new Date(), lastError: null },
      });
      await tx.facebookPage.updateMany({
        where: { metaConnectionId: id, archivedAt: null },
        data: { status: 'disconnected' },
      });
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
    const importedRows = await createTenantClient(ctx).facebookPage.findMany({
      where: { providerPageId: { in: cached.data.map((page) => page.providerPageId) }, archivedAt: null },
      select: { providerPageId: true },
    });
    const imported = new Set(importedRows.map((page) => page.providerPageId));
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
    const prepared: ImportPrepared[] = [];
    for (const pageId of pageIds) {
      const page = selected.get(pageId)!;
      const capabilities = await this.callMeta(() =>
        this.adapter.checkCapabilities(page.pageToken, AbortSignal.timeout(8_000)),
      );
      prepared.push({ page, capabilities });
    }

    const imported = await withTenantTx(ctx, async (tx) => {
      const rows: FacebookPage[] = [];
      for (const item of prepared) {
        const existing = await tx.facebookPage.findFirst({
          where: { providerPageId: item.page.id, archivedAt: null },
        });
        if (existing) {
          rows.push(
            await tx.facebookPage.update({
              where: { id: existing.id },
              data: {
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
              },
            }),
          );
          continue;
        }
        const created = await tx.facebookPage.create({
          data: {
            organizationId: ctx.organizationId,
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
          },
        });
        rows.push(
          await tx.facebookPage.update({
            where: { id: created.id },
            data: {
              pageTokenEnc: this.secrets.seal(
                item.page.pageToken,
                'facebook_pages:' + created.id + ':page_token',
              ),
            },
          }),
        );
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
    const db = createTenantClient(ctx);
    const pages = await db.facebookPage.findMany({
      where: { metaConnectionId: connectionId, archivedAt: null },
      orderBy: { id: 'asc' },
    });
    const updates: Array<{
      page: FacebookPage;
      capabilities?: PageCapabilities;
      status: 'active' | 'limited' | 'disconnected';
    }> = [];
    let needsReconnect = false;
    for (const page of pages) {
      const pageToken = await this.secrets.reveal(ctx, page.pageTokenEnc, {
        capability: 'meta.refresh_capabilities',
        resourceType: 'facebook_pages',
        resourceId: page.id,
        aadField: 'page_token',
      });
      try {
        const capabilities = await this.adapter.checkCapabilities(pageToken, AbortSignal.timeout(8_000));
        updates.push({ page, capabilities, status: 'active' });
      } catch (error) {
        if (error instanceof MetaApiError && error.code === 190) {
          needsReconnect = true;
          updates.push({ page, status: 'disconnected' });
          continue;
        }
        if (error instanceof MetaApiError && error.kind === 'PERMISSION') {
          updates.push({ page, status: 'limited' });
          continue;
        }
        throw mapMetaError(error);
      }
    }

    await withTenantTx(ctx, async (tx) => {
      for (const update of updates) {
        await tx.facebookPage.update({
          where: { id: update.page.id },
          data: {
            status: update.status,
            capabilityCheckedAt: new Date(),
            ...(update.capabilities ? { capabilities: update.capabilities } : {}),
          },
        });
      }
      if (needsReconnect) {
        await tx.metaConnection.update({
          where: { id: connectionId },
          data: { status: 'needs_reconnect', lastCheckedAt: new Date(), lastError: 'token_190' },
        });
        await new DomainEventRepository(ctx, tx).append(
          {
            type: 'connection.needs_reconnect',
            aggregateType: 'meta_connection',
            aggregateId: connectionId,
            payload: { connectionId },
          },
          ['notify'],
        );
      } else {
        await tx.metaConnection.update({
          where: { id: connectionId },
          data: { status: 'active', lastCheckedAt: new Date(), lastError: null },
        });
      }
    });
    return { ok: true, needs_reconnect: needsReconnect };
  }

  private async connection(ctx: TenantContext, id: string): Promise<MetaConnection> {
    const row = await createTenantClient(ctx).metaConnection.findFirst({ where: { id } });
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
  ): Promise<Map<string, ManagedPage>> {
    const found = new Map<string, ManagedPage>();
    let cursor: string | undefined;
    for (let pageNo = 0; pageNo < 100; pageNo++) {
      const result = await this.callMeta(() =>
        this.adapter.listManagedPages(userToken, cursor, AbortSignal.timeout(8_000)),
      );
      for (const page of result.pages) {
        if (wanted.has(page.id)) found.set(page.id, page);
      }
      if (found.size === wanted.size || !result.next) break;
      cursor = result.next;
    }
    return found;
  }

  private async callMeta<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw mapMetaError(error);
    }
  }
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
