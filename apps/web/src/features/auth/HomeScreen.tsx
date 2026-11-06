import { apiFetch } from '../../lib/api';
import { useEffect, useState, type FormEvent } from 'react';
import { readCookie } from '../admin/AdminScreen';

export interface Health {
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

export interface AuthMeResponse {
  user: { id: string; email: string; displayName: string };
  organization: { id: string; name: string; slug: string };
  role: string;
  organizations: Array<{ id: string; name: string; slug: string; role: string }>;
  mfa_enabled?: boolean;
  mfa_required?: boolean;
}

export interface OrgMemberView {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  role: string;
  acceptedAt: string | null;
  disabledAt: string | null;
}

export function LegacyHomeScreen() {
  const inviteToken = window.location.pathname.startsWith('/invite/')
    ? window.location.pathname.slice('/invite/'.length)
    : null;
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('owner@tdh.local');
  const [password, setPassword] = useState('');
  const [csrf, setCsrf] = useState<string | null>(null);
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [org, setOrg] = useState<unknown>(null);
  const [members, setMembers] = useState<OrgMemberView[] | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [acceptUrl, setAcceptUrl] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');

  useEffect(() => {
    setCsrf(readCookie('phobo_csrf'));
    void loadMe();
  }, []);

  useEffect(() => {
    if (!me) return;
    apiFetch('/api/v1/admin/health')
      .then((r) => r.json() as Promise<Health>)
      .then(setHealth)
      .catch((e: Error) => setError(e.message));
  }, [me]);

  async function login(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const r = await apiFetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });
    const body = (await r.json()) as {
      csrfToken?: string;
      mfa_required?: boolean;
      error?: { message?: string };
    };
    if (!r.ok) return setError(body.error?.message ?? 'Đăng nhập thất bại');
    if (r.status === 202 || body.mfa_required) {
      window.location.assign('/auth/mfa');
      return;
    }
    setCsrf(body.csrfToken ?? null);
    await loadMe();
  }

  async function loadMe() {
    const r = await apiFetch('/api/v1/auth/me', { credentials: 'include' });
    if (!r.ok) {
      setMe(null);
      return;
    }
    const body = (await r.json()) as AuthMeResponse;
    setMe(body);
    if (body.mfa_required) window.location.assign('/auth/mfa/setup');
  }

  async function loadOrg() {
    const [o, m] = await Promise.all([
      apiFetch('/api/v1/org', { credentials: 'include' }),
      apiFetch('/api/v1/org/members', { credentials: 'include' }),
    ]);
    if (o.ok) setOrg(await o.json());
    if (m.ok) {
      const body = (await m.json()) as { data?: OrgMemberView[] };
      setMembers(body.data ?? []);
    } else {
      setMembers(null);
    }
  }

  async function createInvitation(e: FormEvent) {
    e.preventDefault();
    if (!csrf) return;
    const r = await apiFetch('/api/v1/org/invitations', {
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
    const r = await apiFetch(`/api/v1/invitations/${encodeURIComponent(inviteToken)}/accept`, {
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
    await apiFetch('/api/v1/auth/logout', {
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
      <nav className="mt-4 flex flex-wrap gap-4 text-sm">
        <a className="underline" href="/auth/sessions">
          Phiên đăng nhập
        </a>
        <a className="underline" href="/pages">
          Pages / Brands
        </a>
        <a className="underline" href="/media">
          Media
        </a>
        <a className="underline" href="/content">
          Nội dung
        </a>
        <a className="underline" href="/publications">
          Lịch đăng
        </a>
        <a className="underline" href="/campaigns">
          Campaigns
        </a>
        <a className="underline" href="/insights">
          Insights
        </a>
        <a className="underline" href="/notifications">
          Thông báo
        </a>
      </nav>
      {me?.mfa_required && (
        <div className="mt-4 max-w-2xl rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Tài khoản Owner/Admin bắt buộc bật MFA. Đang chuyển tới trang thiết lập…
        </div>
      )}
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
          {members && (
            <div className="mt-3 overflow-auto rounded border">
              <table className="min-w-full text-left text-xs">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="p-2">Thành viên</th>
                    <th className="p-2">Email</th>
                    <th className="p-2">Vai trò</th>
                    <th className="p-2">Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => (
                    <tr className="border-t" key={member.id}>
                      <td className="p-2">{member.displayName}</td>
                      <td className="p-2 font-mono">{member.email}</td>
                      <td className="p-2">{member.role}</td>
                      <td className="p-2">{member.disabledAt ? 'Đã vô hiệu hóa' : 'Đang hoạt động'}</td>
                    </tr>
                  ))}
                  {members.length === 0 && (
                    <tr>
                      <td className="p-2 text-slate-500" colSpan={4}>
                        Chưa có thành viên.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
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

export default LegacyHomeScreen;
