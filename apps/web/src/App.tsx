import { useEffect, useState, type FormEvent } from 'react';

interface Health {
  status: 'ok' | 'degraded' | 'down';
  db: { ok: boolean; latencyMs: number };
  redis: { ok: boolean | null; latencyMs: number };
  worker: {
    instances: Array<{ workerId: string; lastSeenAt: string; version: string; ageSec: number }>;
    missing: boolean;
  };
  outbox: { pending: number; oldestPendingAgeSec: number | null; claimedStale: number };
  deliveries: { pending: number; failed: number };
  disk: { mediaPath: string; freeBytes: number; freePct: number };
  version: string;
  time: string;
}

export default function App() {
  if (window.location.pathname === '/pages') return <PagesScreen />;
  if (window.location.pathname === '/audit') return <AuditScreen />;
  if (window.location.pathname === '/admin') return <AdminScreen />;
  const inviteToken = window.location.pathname.startsWith('/invite/')
    ? window.location.pathname.slice('/invite/'.length)
    : null;
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('owner@tdh.local');
  const [password, setPassword] = useState('');
  const [csrf, setCsrf] = useState<string | null>(null);
  const [me, setMe] = useState<unknown>(null);
  const [org, setOrg] = useState<unknown>(null);
  const [members, setMembers] = useState<unknown>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [acceptUrl, setAcceptUrl] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');

  useEffect(() => {
    if (!me) return;
    fetch('/api/v1/admin/health')
      .then((r) => r.json() as Promise<Health>)
      .then(setHealth)
      .catch((e: Error) => setError(e.message));
  }, [me]);

  async function login(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const r = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });
    const body = (await r.json()) as { csrfToken?: string; error?: { message?: string } };
    if (!r.ok) return setError(body.error?.message ?? 'Đăng nhập thất bại');
    setCsrf(body.csrfToken ?? null);
    await loadMe();
  }

  async function loadMe() {
    const r = await fetch('/api/v1/auth/me', { credentials: 'include' });
    if (r.ok) setMe(await r.json());
    else setMe(null);
  }

  async function loadOrg() {
    const [o, m] = await Promise.all([
      fetch('/api/v1/org', { credentials: 'include' }),
      fetch('/api/v1/org/members', { credentials: 'include' }),
    ]);
    if (o.ok) setOrg(await o.json());
    if (m.ok) setMembers(await m.json());
  }

  async function createInvitation(e: FormEvent) {
    e.preventDefault();
    if (!csrf) return;
    const r = await fetch('/api/v1/org/invitations', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ email: inviteEmail, role: 'viewer' }),
    });
    const body = (await r.json()) as { acceptUrl?: string; error?: { message?: string } };
    if (!r.ok) return setError(body.error?.message ?? 'Không tạo được invitation');
    setAcceptUrl(body.acceptUrl ?? null);
  }

  async function acceptInvitation(e: FormEvent) {
    e.preventDefault();
    if (!inviteToken) return;
    const r = await fetch(`/api/v1/invitations/${encodeURIComponent(inviteToken)}/accept`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayName, password }),
    });
    const body = (await r.json()) as { csrfToken?: string; error?: { message?: string } };
    if (!r.ok) return setError(body.error?.message ?? 'Không nhận được invitation');
    setCsrf(body.csrfToken ?? null);
    window.history.replaceState({}, '', '/org');
    await loadMe();
    await loadOrg();
  }

  async function logout() {
    if (!csrf) return;
    await fetch('/api/v1/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf-token': csrf },
    });
    setCsrf(null);
    setMe(null);
  }

  if (inviteToken) {
    return (
      <main className="min-h-screen bg-slate-50 text-slate-900 p-8">
        <h1 className="text-2xl font-semibold">Nhận lời mời PhoBo</h1>
        {error && <p className="text-red-600 mt-2">{error}</p>}
        <form className="mt-6 max-w-md space-y-3" onSubmit={acceptInvitation}>
          <input
            className="w-full border rounded p-2"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Tên hiển thị (nếu là người dùng mới)"
          />
          <input
            className="w-full border rounded p-2"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Mật khẩu (>= 10 ký tự nếu là người dùng mới)"
            type="password"
          />
          <button className="border rounded px-3 py-2" type="submit">
            Nhận lời mời
          </button>
        </form>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 p-8">
      <h1 className="text-2xl font-semibold">PhoBo</h1>
      <p className="text-slate-600 mt-1">TDH Phở Bò Manager — khung DB-00</p>
      <section className="mt-6 rounded-lg border bg-white p-4 max-w-md">
        <h2 className="font-medium">API health</h2>
        {error && <p className="text-red-600 mt-2">Không gọi được API: {error}</p>}
        {health ? (
          <ul className="mt-2 text-sm space-y-1">
            <li>
              status:{' '}
              <b className={health.status === 'ok' ? 'text-green-700' : 'text-amber-700'}>{health.status}</b>
            </li>
            <li>
              db: {String(health.db.ok)} ({health.db.latencyMs} ms)
            </li>
            <li>
              redis: {health.redis.ok === null ? 'không cấu hình' : String(health.redis.ok)} (
              {health.redis.latencyMs} ms)
            </li>
            <li>version: {health.version}</li>
          </ul>
        ) : (
          !error && <p className="mt-2 text-sm text-slate-500">Đang kiểm tra…</p>
        )}
      </section>
      <section className="mt-6 rounded-lg border bg-white p-4 max-w-md">
        <h2 className="font-medium">AUTH-01 smoke</h2>
        {!me ? (
          <form className="mt-3 space-y-3" onSubmit={login}>
            <input
              className="w-full border rounded p-2"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email"
            />
            <input
              className="w-full border rounded p-2"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mật khẩu"
              type="password"
            />
            <button className="border rounded px-3 py-2" type="submit">
              Đăng nhập
            </button>
          </form>
        ) : (
          <>
            <pre className="mt-3 text-xs overflow-auto">{JSON.stringify(me, null, 2)}</pre>
            <button className="border rounded px-3 py-2 mt-3 mr-2" type="button" onClick={loadOrg}>
              Tải /org
            </button>
            <button className="border rounded px-3 py-2 mt-3" type="button" onClick={logout}>
              Đăng xuất
            </button>
          </>
        )}
      </section>
      {Boolean(me) && (
        <section className="mt-6 rounded-lg border bg-white p-4 max-w-2xl">
          <h2 className="font-medium">ORG-01 smoke</h2>
          {Boolean(org) && <pre className="mt-2 text-xs overflow-auto">{JSON.stringify(org, null, 2)}</pre>}
          {Boolean(members) && (
            <pre className="mt-2 text-xs overflow-auto">{JSON.stringify(members, null, 2)}</pre>
          )}
          <form className="mt-4 flex gap-2" onSubmit={createInvitation}>
            <input
              className="flex-1 border rounded p-2"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="Email mời"
            />
            <button className="border rounded px-3 py-2" type="submit">
              Tạo invitation viewer
            </button>
          </form>
          {acceptUrl && <p className="mt-2 text-sm break-all">acceptUrl: {acceptUrl}</p>}
        </section>
      )}
    </main>
  );
}

interface PageRow {
  id: string;
  name: string;
  provider_page_id: string;
  status: string;
}

interface GrantRow {
  membership_id: string;
  permissions: string[];
}

function PagesScreen() {
  const [pages, setPages] = useState<PageRow[]>([]);
  const [pageId, setPageId] = useState('');
  const [grantsJson, setGrantsJson] = useState('[]');
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void loadPages();
  }, []);

  useEffect(() => {
    if (!pageId) return;
    void fetch(`/api/v1/pages/${encodeURIComponent(pageId)}/grants`, { credentials: 'include' }).then(
      async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { data: GrantRow[] };
        setGrantsJson(
          JSON.stringify(
            body.data.map((grant) => ({
              membership_id: grant.membership_id,
              permissions: grant.permissions,
            })),
            null,
            2,
          ),
        );
      },
    );
  }, [pageId]);

  async function loadPages() {
    const response = await fetch('/api/v1/pages', { credentials: 'include' });
    if (!response.ok) {
      setMessage(response.status === 401 ? 'Cần đăng nhập trước khi mở /pages.' : 'Không tải được Pages.');
      return;
    }
    const body = (await response.json()) as { data: PageRow[] };
    setPages(body.data);
    setPageId((current) => current || body.data[0]?.id || '');
  }

  async function saveGrants(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const grants = JSON.parse(grantsJson) as unknown;
      const csrf = readCookie('phobo_csrf');
      const response = await fetch(`/api/v1/pages/${encodeURIComponent(pageId)}/grants`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf ?? '' },
        body: JSON.stringify({ grants }),
      });
      const body = (await response.json()) as { error?: { message?: string } };
      setMessage(response.ok ? 'Đã cập nhật page grants.' : (body.error?.message ?? 'Cập nhật thất bại.'));
    } catch {
      setMessage('JSON grants không hợp lệ.');
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 p-8">
      <div className="flex items-center justify-between max-w-4xl">
        <div>
          <h1 className="text-2xl font-semibold">Pages</h1>
          <p className="text-slate-600 mt-1">Danh sách Page và form thay thế grants dành cho Admin.</p>
        </div>
        <a className="underline text-sm" href="/">
          Về trang chính
        </a>
      </div>
      {message && <p className="mt-4 text-sm">{message}</p>}
      <section className="mt-6 max-w-4xl rounded-lg border bg-white p-4">
        <h2 className="font-medium">Facebook Pages</h2>
        <ul className="mt-3 divide-y text-sm">
          {pages.map((page) => (
            <li key={page.id} className="py-2 flex justify-between gap-4">
              <span>{page.name}</span>
              <span className="text-slate-500">
                {page.provider_page_id} · {page.status}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="mt-6 max-w-4xl rounded-lg border bg-white p-4">
        <h2 className="font-medium">Page grants</h2>
        <form className="mt-3 space-y-3" onSubmit={saveGrants}>
          <select
            className="w-full border rounded p-2"
            value={pageId}
            onChange={(e) => setPageId(e.target.value)}
          >
            {pages.map((page) => (
              <option value={page.id} key={page.id}>
                {page.name}
              </option>
            ))}
          </select>
          <textarea
            className="w-full min-h-64 border rounded p-2 font-mono text-xs"
            value={grantsJson}
            onChange={(e) => setGrantsJson(e.target.value)}
          />
          <button className="border rounded px-3 py-2" type="submit" disabled={!pageId}>
            Lưu toàn bộ grants
          </button>
        </form>
      </section>
    </main>
  );
}

interface AdminOutboxRow {
  kind: string;
  aggregateId: string;
  generation: number;
  attempts: number;
  availableAt: string;
  lastError: string | null;
}

interface AdminFlagRow {
  key: string;
  enabled: boolean;
  payload: unknown;
  scope: 'organization' | 'global' | 'default';
  globalEnabled: boolean;
  globalPayload: unknown;
}

function AdminScreen() {
  const [health, setHealth] = useState<Health | null>(null);
  const [outbox, setOutbox] = useState<AdminOutboxRow[]>([]);
  const [flags, setFlags] = useState<AdminFlagRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void loadAdmin();
  }, []);

  async function loadAdmin() {
    setMessage(null);
    const [healthRes, outboxRes, flagsRes] = await Promise.all([
      fetch('/api/v1/admin/health', { credentials: 'include' }),
      fetch('/api/v1/admin/outbox?status=pending&limit=50', { credentials: 'include' }),
      fetch('/api/v1/admin/flags', { credentials: 'include' }),
    ]);
    if (!healthRes.ok || !outboxRes.ok || !flagsRes.ok) {
      setMessage(
        healthRes.status === 401
          ? 'Cần đăng nhập trước khi mở /admin.'
          : 'Trang admin chỉ dành cho Owner/Admin.',
      );
      if (healthRes.ok) setHealth((await healthRes.json()) as Health);
      return;
    }
    setHealth((await healthRes.json()) as Health);
    setOutbox(((await outboxRes.json()) as { data: AdminOutboxRow[] }).data);
    setFlags(((await flagsRes.json()) as { data: AdminFlagRow[] }).data);
  }

  async function toggleFlag(flag: AdminFlagRow, scope: 'organization' | 'global') {
    const csrf = readCookie('phobo_csrf') ?? '';
    const enabled = scope === 'global' ? !flag.globalEnabled : !flag.enabled;
    const payload = scope === 'global' ? flag.globalPayload : flag.payload;
    const response = await fetch('/api/v1/admin/flags', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ key: flag.key, enabled, payload, scope }),
    });
    const body = (await response.json()) as AdminFlagRow & { error?: { message?: string } };
    if (!response.ok) {
      setMessage(body.error?.message ?? 'Không cập nhật được feature flag.');
      return;
    }
    setMessage(`Đã cập nhật ${flag.key} ở scope ${scope}.`);
    await loadAdmin();
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 p-8">
      <div className="max-w-6xl">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold">Admin operations</h1>
            <p className="text-slate-600 mt-1">Health, worker heartbeat, outbox và feature flags.</p>
          </div>
          <a className="underline text-sm" href="/">
            Về trang chính
          </a>
        </div>
        {message && <p className="mt-4 text-sm">{message}</p>}
        {health && (
          <>
            <section className="mt-6 grid gap-3 md:grid-cols-4">
              <AdminCard title="Status" value={health.status} />
              <AdminCard title="DB" value={`${health.db.ok ? 'OK' : 'FAIL'} · ${health.db.latencyMs}ms`} />
              <AdminCard
                title="Redis"
                value={
                  health.redis.ok === null
                    ? 'N/A'
                    : `${health.redis.ok ? 'OK' : 'FAIL'} · ${health.redis.latencyMs}ms`
                }
              />
              <AdminCard
                title="Disk"
                value={`${health.disk.freePct.toFixed(1)}% · ${formatBytes(health.disk.freeBytes)}`}
              />
              <AdminCard title="Outbox pending" value={String(health.outbox.pending)} />
              <AdminCard title="Claim stale" value={String(health.outbox.claimedStale)} />
              <AdminCard title="Delivery failed" value={String(health.deliveries.failed)} />
              <AdminCard title="Worker missing" value={String(health.worker.missing)} />
            </section>
            <section className="mt-6 rounded-lg border bg-white p-4">
              <h2 className="font-medium">Workers</h2>
              <table className="mt-3 min-w-full text-sm">
                <thead>
                  <tr className="text-left">
                    <th className="p-2">Worker</th>
                    <th>Version</th>
                    <th>Last seen</th>
                    <th>Age</th>
                  </tr>
                </thead>
                <tbody>
                  {health.worker.instances.map((worker) => (
                    <tr key={worker.workerId} className="border-t">
                      <td className="p-2 font-mono">{worker.workerId}</td>
                      <td>{worker.version}</td>
                      <td>{new Date(worker.lastSeenAt).toLocaleString()}</td>
                      <td>{worker.ageSec}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
        <section className="mt-6 rounded-lg border bg-white p-4 overflow-auto">
          <h2 className="font-medium">Pending outbox</h2>
          <table className="mt-3 min-w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="p-2">Kind</th>
                <th>Aggregate</th>
                <th>Gen</th>
                <th>Attempts</th>
                <th>Available</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {outbox.map((row) => (
                <tr key={`${row.kind}:${row.aggregateId}:${row.generation}`} className="border-t">
                  <td className="p-2">{row.kind}</td>
                  <td className="font-mono">{row.aggregateId}</td>
                  <td>{row.generation}</td>
                  <td>{row.attempts}</td>
                  <td>{new Date(row.availableAt).toLocaleString()}</td>
                  <td>{row.lastError ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="mt-6 rounded-lg border bg-white p-4">
          <h2 className="font-medium">Feature flags</h2>
          <div className="mt-3 divide-y">
            {flags.map((flag) => (
              <div key={flag.key} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono text-sm">{flag.key}</div>
                  <div className="text-xs text-slate-500">
                    {flag.scope} · {flag.enabled ? 'enabled' : 'disabled'}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    className="border rounded px-3 py-1 text-sm"
                    type="button"
                    onClick={() => void toggleFlag(flag, 'organization')}
                  >
                    Toggle org
                  </button>
                  <button
                    className="border rounded px-3 py-1 text-sm"
                    type="button"
                    onClick={() => void toggleFlag(flag, 'global')}
                  >
                    Toggle global
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}

function AdminCard({ title, value }: { title: string; value: string }) {
  return (
    <div className="rounded-lg border bg-white p-4">
      <div className="text-xs uppercase text-slate-500">{title}</div>
      <div className="mt-1 font-medium">{value}</div>
    </div>
  );
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}

function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return value ? decodeURIComponent(value.slice(prefix.length)) : null;
}

interface AuditRow {
  id: string;
  action: string;
  actorUserId: string | null;
  actor: { email: string; displayName: string } | null;
  targetType: string;
  targetId: string | null;
  payload: unknown;
  ip: string | null;
  createdAt: string;
}

function AuditScreen() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [action, setAction] = useState('');
  const [actorUserId, setActorUserId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadAudit();
  }, []);

  async function loadAudit(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    const query = new URLSearchParams();
    if (action) query.set('action', action);
    if (actorUserId) query.set('actor_user_id', actorUserId);
    if (from) query.set('from', new Date(from).toISOString());
    if (to) query.set('to', new Date(to).toISOString());
    const response = await fetch('/api/v1/audit?' + query.toString(), { credentials: 'include' });
    const body = (await response.json()) as { data?: AuditRow[]; error?: { message?: string } };
    if (!response.ok) return setError(body.error?.message ?? 'Không tải được audit log');
    setRows(body.data ?? []);
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 p-8">
      <div className="max-w-6xl">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold">Audit log</h1>
            <p className="text-slate-600 mt-1">Tra cứu theo action, user và khoảng thời gian.</p>
          </div>
          <a className="underline text-sm" href="/">
            Về trang chính
          </a>
        </div>
        <form className="mt-6 grid gap-3 md:grid-cols-4" onSubmit={loadAudit}>
          <input
            className="border rounded p-2"
            placeholder="Action"
            value={action}
            onChange={(e) => setAction(e.target.value)}
          />
          <input
            className="border rounded p-2"
            placeholder="Actor user UUID"
            value={actorUserId}
            onChange={(e) => setActorUserId(e.target.value)}
          />
          <input
            className="border rounded p-2"
            type="datetime-local"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <input
            className="border rounded p-2"
            type="datetime-local"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          <button className="border rounded px-3 py-2 md:col-span-4" type="submit">
            Lọc
          </button>
        </form>
        {error && <p className="mt-4 text-red-600">{error}</p>}
        <div className="mt-6 overflow-auto rounded-lg border bg-white">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="p-3">Thời gian</th>
                <th className="p-3">Action</th>
                <th className="p-3">Actor</th>
                <th className="p-3">Target</th>
                <th className="p-3">Payload</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr className="border-b align-top" key={row.id}>
                  <td className="p-3 whitespace-nowrap">{new Date(row.createdAt).toLocaleString()}</td>
                  <td className="p-3 font-mono">{row.action}</td>
                  <td className="p-3">
                    {row.actor
                      ? row.actor.email + ' · ' + row.actor.displayName
                      : (row.actorUserId ?? 'system')}
                  </td>
                  <td className="p-3">{row.targetType + (row.targetId ? ':' + row.targetId : '')}</td>
                  <td className="p-3 font-mono text-xs">
                    <pre>{JSON.stringify(row.payload, null, 2)}</pre>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
