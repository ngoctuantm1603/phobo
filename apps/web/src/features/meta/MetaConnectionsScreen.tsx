import { apiFetch } from '../../lib/api';
import { useEffect, useState } from 'react';
import { readCookie } from '../admin/AdminScreen';
import { formatDateTime } from '../../lib/format';
import { ConfirmDialog } from '../../components/ui';
import { showToast } from '../../components/Toast';
import metaAppSetupMarkdown from '../../../../../docs/META-APP-SETUP.md?raw';

export interface MetaConnectionRow {
  id: string;
  status: string;
  providerUserId?: string;
  provider_user_id?: string;
  grantedScopes?: string[];
  granted_scopes?: string[];
  tokenExpiresAt?: string | null;
  token_expires_at?: string | null;
  lastCheckedAt?: string | null;
  last_checked_at?: string | null;
  lastError?: string | null;
  last_error?: string | null;
  createdAt?: string;
  created_at?: string;
}

export interface AvailableMetaPage {
  providerPageId: string;
  name: string;
  category: string | null;
  pictureUrl: string | null;
  tasks: string[];
  imported: boolean;
}

const META_APP_SETUP_DOC_URL = `data:text/markdown;charset=utf-8,${encodeURIComponent(metaAppSetupMarkdown)}`;

export function MetaConnectionsScreen() {
  const connectedId = new URLSearchParams(window.location.search).get('connected');
  const [connections, setConnections] = useState<MetaConnectionRow[]>([]);
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null);
  const [availablePages, setAvailablePages] = useState<AvailableMetaPage[]>([]);
  const [availableCursor, setAvailableCursor] = useState<string | null>(null);
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([]);
  const [pageSearch, setPageSearch] = useState('');
  const [importProgress, setImportProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(
    connectedId ? 'Đã kết nối Meta. Bạn có thể chọn Page để nhập.' : null,
  );
  const [startingOauth, setStartingOauth] = useState(false);
  const [metaUnconfigured, setMetaUnconfigured] = useState(false);
  const [loadingPages, setLoadingPages] = useState(false);
  const [busyConnectionId, setBusyConnectionId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<MetaConnectionRow | null>(null);

  useEffect(() => {
    void loadConnections();
  }, []);

  async function loadConnections() {
    setError(null);
    try {
      const response = await apiFetch('/api/v1/meta/connections', { credentials: 'include' });
      const body = (await response.json()) as {
        data?: MetaConnectionRow[];
        error?: { message?: string };
      };
      if (!response.ok) {
        setError(
          body.error?.message ??
            (response.status === 401
              ? 'Cần đăng nhập trước khi quản lý kết nối Meta.'
              : 'Không tải được danh sách kết nối Meta.'),
        );
        return;
      }
      setConnections(body.data ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tải được danh sách kết nối Meta.');
    }
  }

  async function startOauth() {
    setStartingOauth(true);
    setMetaUnconfigured(false);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch('/api/v1/meta/connect/start', { credentials: 'include' });
      const body = (await response.json()) as {
        url?: string;
        error?: { code?: string; message?: string };
      };
      if (!response.ok || !body.url) {
        if (body.error?.code === 'META_UNAVAILABLE' && body.error.message === 'META_NOT_CONFIGURED') {
          setMetaUnconfigured(true);
          return;
        }
        setError(body.error?.message ?? 'Không bắt đầu được kết nối Meta.');
        return;
      }
      window.location.assign(body.url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không bắt đầu được kết nối Meta.');
    } finally {
      setStartingOauth(false);
    }
  }

  async function loadAvailablePages(connectionId: string, cursor?: string) {
    setLoadingPages(true);
    setError(null);
    if (!cursor) {
      setActiveConnectionId(connectionId);
      setAvailablePages([]);
      setAvailableCursor(null);
      setSelectedPageIds([]);
    }
    try {
      const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const response = await apiFetch(
        `/api/v1/meta/connections/${encodeURIComponent(connectionId)}/available-pages${suffix}`,
        { credentials: 'include' },
      );
      const body = (await response.json()) as {
        data?: AvailableMetaPage[];
        next_cursor?: string | null;
        error?: { message?: string };
      };
      if (!response.ok) {
        setError(body.error?.message ?? 'Không tải được danh sách Page từ Meta.');
        return;
      }
      const nextRows = body.data ?? [];
      setAvailablePages((current) => (cursor ? mergeAvailablePages(current, nextRows) : nextRows));
      setAvailableCursor(body.next_cursor ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tải được danh sách Page từ Meta.');
    } finally {
      setLoadingPages(false);
    }
  }

  function togglePage(providerPageId: string) {
    setSelectedPageIds((current) => {
      if (current.includes(providerPageId)) return current.filter((pageId) => pageId !== providerPageId);
      if (current.length >= 20) {
        setError('Mỗi lần chỉ nhập tối đa 20 Page.');
        return current;
      }
      setError(null);
      return [...current, providerPageId];
    });
  }

  async function importSelectedPages() {
    if (!activeConnectionId || selectedPageIds.length === 0 || selectedPageIds.length > 20) {
      if (selectedPageIds.length > 20) setError('Mỗi lần chỉ nhập tối đa 20 Page.');
      return;
    }
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusyConnectionId(activeConnectionId);
    setImportProgress(`Đang nhập ${selectedPageIds.length} Page…`);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch(
        `/api/v1/meta/connections/${encodeURIComponent(activeConnectionId)}/import-pages`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ page_ids: selectedPageIds }),
        },
      );
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        const failure = body.error?.message ?? 'Không nhập được Page đã chọn.';
        setError(failure);
        showToast(failure, 'error');
        return;
      }
      const count = selectedPageIds.length;
      setImportProgress(`${count}/${count} Page đã nhập`);
      const success = `Đã nhập ${count} Page.`;
      setMessage(success);
      showToast(success, 'success');
      setSelectedPageIds([]);
      await loadAvailablePages(activeConnectionId);
    } catch (caught) {
      const failure = caught instanceof Error ? caught.message : 'Không nhập được Page đã chọn.';
      setError(failure);
      showToast(failure, 'error');
    } finally {
      setBusyConnectionId(null);
    }
  }

  async function refreshCapabilities(connectionId: string) {
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusyConnectionId(connectionId);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch(
        `/api/v1/meta/connections/${encodeURIComponent(connectionId)}/refresh-capabilities`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'x-csrf-token': csrf },
        },
      );
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        const failure = body.error?.message ?? 'Không làm mới được quyền của Page.';
        setError(failure);
        showToast(failure, 'error');
        return;
      }
      const success = 'Đã làm mới quyền của các Page trong kết nối.';
      setMessage(success);
      showToast(success, 'success');
      await loadConnections();
    } catch (caught) {
      const failure = caught instanceof Error ? caught.message : 'Không làm mới được quyền của Page.';
      setError(failure);
      showToast(failure, 'error');
    } finally {
      setBusyConnectionId(null);
    }
  }

  async function revokeConnection(connection: MetaConnectionRow) {
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusyConnectionId(connection.id);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch(`/api/v1/meta/connections/${encodeURIComponent(connection.id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-csrf-token': csrf },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        const failure = body.error?.message ?? 'Không thu hồi được kết nối Meta.';
        setError(failure);
        showToast(failure, 'error');
        return;
      }
      if (activeConnectionId === connection.id) {
        setActiveConnectionId(null);
        setAvailablePages([]);
        setAvailableCursor(null);
        setSelectedPageIds([]);
      }
      const success = 'Đã thu hồi kết nối Meta. Dữ liệu Page đã nhập vẫn được giữ lại.';
      setMessage(success);
      showToast(success, 'success');
      await loadConnections();
    } catch (caught) {
      const failure = caught instanceof Error ? caught.message : 'Không thu hồi được kết nối Meta.';
      setError(failure);
      showToast(failure, 'error');
    } finally {
      setBusyConnectionId(null);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Kết nối Meta</h1>
            <p className="mt-1 text-sm text-slate-600">
              Kết nối tài khoản Meta, chọn các Facebook Page cần quản lý và làm mới quyền khi cần.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              className="rounded-lg border bg-white px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
              type="button"
              disabled={startingOauth}
              onClick={() => void startOauth()}
            >
              {startingOauth ? 'Đang mở Meta…' : 'Kết nối Meta'}
            </button>
            <a className="text-sm underline" href="/">
              Về trang chính
            </a>
          </div>
        </div>

        {message && (
          <p className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
            {message}
          </p>
        )}
        {metaUnconfigured && (
          <div
            className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
            role="status"
          >
            <p className="font-medium">Meta chưa được cấu hình cho môi trường này.</p>
            <p className="mt-1">
              Thiết lập App ID, App Secret và callback theo runbook rồi khởi động lại API/worker trước khi kết
              nối.
            </p>
            <a
              className="mt-2 inline-block font-medium underline"
              href={META_APP_SETUP_DOC_URL}
              target="_blank"
              rel="noreferrer"
              download="META-APP-SETUP.md"
            >
              Mở hướng dẫn cấu hình Meta App
            </a>
          </div>
        )}
        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}

        <section className="mt-6 space-y-4">
          {connections.length === 0 && !error ? (
            <div className="rounded-xl border bg-white p-8 text-center text-sm text-slate-500">
              Chưa có kết nối Meta nào.
            </div>
          ) : (
            connections.map((connection) => {
              const providerUserId = connection.providerUserId ?? connection.provider_user_id ?? '—';
              const scopes = connection.grantedScopes ?? connection.granted_scopes ?? [];
              const expiresAt = connection.tokenExpiresAt ?? connection.token_expires_at;
              const lastCheckedAt = connection.lastCheckedAt ?? connection.last_checked_at;
              const lastError = connection.lastError ?? connection.last_error;
              const busy = busyConnectionId === connection.id;
              const active = connection.status === 'active';
              return (
                <article key={connection.id} className="rounded-xl border bg-white p-4 shadow-sm sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-medium">Meta user {providerUserId}</h2>
                        <span
                          className={`rounded-full px-2 py-1 text-xs ${metaConnectionStatusClass(connection.status)}`}
                        >
                          {connection.status}
                        </span>
                      </div>
                      <p className="mt-2 break-all text-xs text-slate-500">ID: {connection.id}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {expiresAt
                          ? `Token hết hạn: ${formatDateTime(expiresAt)}`
                          : 'Token không có ngày hết hạn'}
                        {lastCheckedAt ? ` · kiểm tra: ${formatDateTime(lastCheckedAt)}` : ''}
                      </p>
                      {scopes.length > 0 && (
                        <p className="mt-2 text-xs text-slate-500">Scopes: {scopes.join(', ')}</p>
                      )}
                      {lastError && <p className="mt-2 text-sm text-red-700">Lỗi gần nhất: {lastError}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        className="rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={!active || busy || loadingPages}
                        onClick={() => void loadAvailablePages(connection.id)}
                      >
                        Chọn Page
                      </button>
                      <button
                        className="rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={!active || busy}
                        onClick={() => void refreshCapabilities(connection.id)}
                      >
                        {busy ? 'Đang xử lý…' : 'Làm mới quyền'}
                      </button>
                      <button
                        className="rounded border px-3 py-2 text-sm text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={connection.status === 'revoked' || busy}
                        onClick={() => setRevokeTarget(connection)}
                      >
                        Thu hồi
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </section>

        {activeConnectionId && (
          <section className="mt-6 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-medium">Page có thể nhập</h2>
                <p className="mt-1 text-xs text-slate-500">Chọn các Page chưa nhập rồi thêm vào PhoBo.</p>
              </div>
              <button
                className="rounded-lg border px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                type="button"
                disabled={
                  selectedPageIds.length === 0 ||
                  selectedPageIds.length > 20 ||
                  busyConnectionId === activeConnectionId
                }
                onClick={() => void importSelectedPages()}
              >
                Nhập {selectedPageIds.length > 0 ? `${selectedPageIds.length} Page` : 'Page đã chọn'}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <input
                aria-label="Tìm kiếm Page Meta"
                className="min-w-48 flex-1 rounded border p-2 text-sm"
                placeholder="Tìm Page theo tên hoặc ID"
                value={pageSearch}
                onChange={(event) => setPageSearch(event.target.value)}
              />
              <span className="text-sm text-slate-600">Đã chọn {selectedPageIds.length}/20</span>
              <button
                type="button"
                className="rounded border px-3 py-2 text-sm"
                onClick={() =>
                  setSelectedPageIds((current) =>
                    [
                      ...new Set([
                        ...current,
                        ...availablePages
                          .filter(
                            (page) =>
                              !page.imported &&
                              `${page.name} ${page.providerPageId}`
                                .toLocaleLowerCase('vi-VN')
                                .includes(pageSearch.toLocaleLowerCase('vi-VN')),
                          )
                          .map((page) => page.providerPageId),
                      ]),
                    ].slice(0, 20),
                  )
                }
              >
                Chọn tối đa 20 Page phù hợp
              </button>
              {importProgress && (
                <span role="status" className="text-sm">
                  {importProgress}
                </span>
              )}
            </div>

            {loadingPages && availablePages.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Đang tải danh sách Page từ Meta…</p>
            ) : availablePages.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Không có Page nào để hiển thị.</p>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {availablePages
                  .filter((page) =>
                    `${page.name} ${page.providerPageId}`
                      .toLocaleLowerCase('vi-VN')
                      .includes(pageSearch.trim().toLocaleLowerCase('vi-VN')),
                  )
                  .map((page) => {
                    const checked = page.imported || selectedPageIds.includes(page.providerPageId);
                    return (
                      <label
                        key={page.providerPageId}
                        className={`flex gap-3 rounded-lg border p-3 ${
                          page.imported ? 'bg-slate-50 text-slate-500' : 'cursor-pointer hover:bg-slate-50'
                        }`}
                      >
                        <input
                          className="mt-1"
                          type="checkbox"
                          checked={checked}
                          disabled={page.imported}
                          onChange={() => togglePage(page.providerPageId)}
                        />
                        {page.pictureUrl ? (
                          <img
                            className="h-12 w-12 shrink-0 rounded object-cover"
                            src={page.pictureUrl}
                            alt=""
                          />
                        ) : (
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-slate-100 text-xs">
                            Page
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium" title={page.name}>
                            {page.name}
                          </p>
                          <p className="mt-1 text-xs text-slate-500">
                            {page.category ?? 'Không có danh mục'}
                          </p>
                          {page.tasks.length > 0 && (
                            <p className="mt-1 line-clamp-2 text-xs text-slate-400">
                              {page.tasks.join(', ')}
                            </p>
                          )}
                          {page.imported && (
                            <p className="mt-1 text-xs font-medium text-green-700">Đã nhập</p>
                          )}
                        </div>
                      </label>
                    );
                  })}
              </div>
            )}

            {availableCursor && (
              <div className="mt-4 text-center">
                <button
                  className="rounded border px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                  type="button"
                  disabled={loadingPages}
                  onClick={() => void loadAvailablePages(activeConnectionId, availableCursor)}
                >
                  {loadingPages ? 'Đang tải…' : 'Tải thêm Page'}
                </button>
              </div>
            )}
          </section>
        )}
        <ConfirmDialog
          open={Boolean(revokeTarget)}
          title="Thu hồi kết nối Meta?"
          message="Các Page đã nhập vẫn được giữ trong hệ thống, nhưng kết nối này sẽ không còn được sử dụng."
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => {
            const target = revokeTarget;
            setRevokeTarget(null);
            if (target) void revokeConnection(target);
          }}
        />
      </div>
    </main>
  );
}

export function requireCsrf(setError: (message: string) => void): string | null {
  const csrf = readCookie('phobo_csrf');
  if (!csrf) setError('Thiếu CSRF token. Hãy đăng nhập lại rồi thử lại.');
  return csrf;
}

export function mergeAvailablePages(
  current: AvailableMetaPage[],
  incoming: AvailableMetaPage[],
): AvailableMetaPage[] {
  const byId = new Map(current.map((page) => [page.providerPageId, page]));
  for (const page of incoming) byId.set(page.providerPageId, page);
  return [...byId.values()];
}

export function metaConnectionStatusClass(status: string): string {
  if (status === 'active') return 'bg-green-100 text-green-800';
  if (status === 'needs_reconnect') return 'bg-amber-100 text-amber-800';
  if (status === 'revoked') return 'bg-slate-200 text-slate-700';
  return 'bg-slate-100 text-slate-700';
}

export default MetaConnectionsScreen;
