import { apiFetch } from '../../lib/api';
import { useEffect, useState } from 'react';
import { readCookie } from '../admin/AdminScreen';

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

export function MetaConnectionsScreen() {
  const connectedId = new URLSearchParams(window.location.search).get('connected');
  const [connections, setConnections] = useState<MetaConnectionRow[]>([]);
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null);
  const [availablePages, setAvailablePages] = useState<AvailableMetaPage[]>([]);
  const [availableCursor, setAvailableCursor] = useState<string | null>(null);
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(
    connectedId ? '�� k?t n?i Meta. B?n c� th? ch?n Page d? import.' : null,
  );
  const [startingOauth, setStartingOauth] = useState(false);
  const [loadingPages, setLoadingPages] = useState(false);
  const [busyConnectionId, setBusyConnectionId] = useState<string | null>(null);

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
              ? 'C?n dang nh?p tru?c khi qu?n l� k?t n?i Meta.'
              : 'Kh�ng t?i du?c danh s�ch k?t n?i Meta.'),
        );
        return;
      }
      setConnections(body.data ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng t?i du?c danh s�ch k?t n?i Meta.');
    }
  }

  async function startOauth() {
    setStartingOauth(true);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch('/api/v1/meta/connect/start', { credentials: 'include' });
      const body = (await response.json()) as { url?: string; error?: { message?: string } };
      if (!response.ok || !body.url) {
        setError(body.error?.message ?? 'Kh�ng b?t d?u du?c k?t n?i Meta.');
        return;
      }
      window.location.assign(body.url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng b?t d?u du?c k?t n?i Meta.');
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
        setError(body.error?.message ?? 'Kh�ng t?i du?c danh s�ch Page t? Meta.');
        return;
      }
      const nextRows = body.data ?? [];
      setAvailablePages((current) => (cursor ? mergeAvailablePages(current, nextRows) : nextRows));
      setAvailableCursor(body.next_cursor ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng t?i du?c danh s�ch Page t? Meta.');
    } finally {
      setLoadingPages(false);
    }
  }

  function togglePage(providerPageId: string) {
    setSelectedPageIds((current) =>
      current.includes(providerPageId)
        ? current.filter((pageId) => pageId !== providerPageId)
        : [...current, providerPageId],
    );
  }

  async function importSelectedPages() {
    if (!activeConnectionId || selectedPageIds.length === 0) return;
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusyConnectionId(activeConnectionId);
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
        setError(body.error?.message ?? 'Kh�ng import du?c Page d� ch?n.');
        return;
      }
      const count = selectedPageIds.length;
      setMessage(`�� import ${count} Page.`);
      setSelectedPageIds([]);
      await loadAvailablePages(activeConnectionId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng import du?c Page d� ch?n.');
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
        setError(body.error?.message ?? 'Kh�ng l�m m?i du?c capabilities.');
        return;
      }
      setMessage('�� l�m m?i capabilities c?a c�c Page trong k?t n?i.');
      await loadConnections();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng l�m m?i du?c capabilities.');
    } finally {
      setBusyConnectionId(null);
    }
  }

  async function revokeConnection(connection: MetaConnectionRow) {
    if (!window.confirm('Thu h?i k?t n?i Meta n�y? C�c Page d� import v?n du?c gi? trong h? th?ng.')) return;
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
        setError(body.error?.message ?? 'Kh�ng thu h?i du?c k?t n?i Meta.');
        return;
      }
      if (activeConnectionId === connection.id) {
        setActiveConnectionId(null);
        setAvailablePages([]);
        setAvailableCursor(null);
        setSelectedPageIds([]);
      }
      setMessage('�� thu h?i k?t n?i Meta. D? li?u Page d� import v?n du?c gi? l?i.');
      await loadConnections();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng thu h?i du?c k?t n?i Meta.');
    } finally {
      setBusyConnectionId(null);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">K?t n?i Meta</h1>
            <p className="mt-1 text-sm text-slate-600">
              K?t n?i t�i kho?n Meta, ch?n c�c Facebook Page c?n qu?n l� v� l�m m?i quy?n khi c?n.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              className="rounded-lg border bg-white px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
              type="button"
              disabled={startingOauth}
              onClick={() => void startOauth()}
            >
              {startingOauth ? '�ang m? Meta�' : 'K?t n?i Meta'}
            </button>
            <a className="text-sm underline" href="/">
              V? trang ch�nh
            </a>
          </div>
        </div>

        {message && (
          <p className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
            {message}
          </p>
        )}
        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}

        <section className="mt-6 space-y-4">
          {connections.length === 0 && !error ? (
            <div className="rounded-xl border bg-white p-8 text-center text-sm text-slate-500">
              Chua c� k?t n?i Meta n�o.
            </div>
          ) : (
            connections.map((connection) => {
              const providerUserId = connection.providerUserId ?? connection.provider_user_id ?? '�';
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
                          ? `Token h?t h?n: ${new Date(expiresAt).toLocaleString()}`
                          : 'Token kh�ng c� ng�y h?t h?n'}
                        {lastCheckedAt ? ` � ki?m tra: ${new Date(lastCheckedAt).toLocaleString()}` : ''}
                      </p>
                      {scopes.length > 0 && (
                        <p className="mt-2 text-xs text-slate-500">Scopes: {scopes.join(', ')}</p>
                      )}
                      {lastError && <p className="mt-2 text-sm text-red-700">L?i g?n nh?t: {lastError}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        className="rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={!active || busy || loadingPages}
                        onClick={() => void loadAvailablePages(connection.id)}
                      >
                        Ch?n Page
                      </button>
                      <button
                        className="rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={!active || busy}
                        onClick={() => void refreshCapabilities(connection.id)}
                      >
                        {busy ? '�ang x? l��' : 'L�m m?i quy?n'}
                      </button>
                      <button
                        className="rounded border px-3 py-2 text-sm text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={connection.status === 'revoked' || busy}
                        onClick={() => void revokeConnection(connection)}
                      >
                        Thu h?i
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
                <h2 className="font-medium">Page c� th? import</h2>
                <p className="mt-1 text-xs text-slate-500">Ch?n c�c Page chua import r?i th�m v�o PhoBo.</p>
              </div>
              <button
                className="rounded-lg border px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                type="button"
                disabled={selectedPageIds.length === 0 || busyConnectionId === activeConnectionId}
                onClick={() => void importSelectedPages()}
              >
                Import {selectedPageIds.length > 0 ? `${selectedPageIds.length} Page` : 'Page d� ch?n'}
              </button>
            </div>

            {loadingPages && availablePages.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">�ang t?i danh s�ch Page t? Meta�</p>
            ) : availablePages.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Kh�ng c� Page n�o d? hi?n th?.</p>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {availablePages.map((page) => {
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
                        <p className="mt-1 text-xs text-slate-500">{page.category ?? 'Kh�ng c� category'}</p>
                        {page.tasks.length > 0 && (
                          <p className="mt-1 line-clamp-2 text-xs text-slate-400">{page.tasks.join(', ')}</p>
                        )}
                        {page.imported && (
                          <p className="mt-1 text-xs font-medium text-green-700">�� import</p>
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
                  {loadingPages ? '�ang t?i�' : 'T?i th�m Page'}
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}

export function requireCsrf(setError: (message: string) => void): string | null {
  const csrf = readCookie('phobo_csrf');
  if (!csrf) setError('Thi?u CSRF token. H�y dang nh?p l?i r?i th? l?i.');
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
