import { useEffect, useState, type FormEvent } from 'react';

interface Health {
  status: 'ok' | 'degraded';
  db: boolean;
  redis: boolean | null;
  version: string;
  time: string;
}

export default function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('owner@tdh.local');
  const [password, setPassword] = useState('');
  const [csrf, setCsrf] = useState<string | null>(null);
  const [me, setMe] = useState<unknown>(null);

  useEffect(() => {
    fetch('/api/v1/admin/health')
      .then((r) => r.json() as Promise<Health>)
      .then(setHealth)
      .catch((e: Error) => setError(e.message));
  }, []);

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
            <li>db: {String(health.db)}</li>
            <li>redis: {health.redis === null ? 'không cấu hình' : String(health.redis)}</li>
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
            <button className="border rounded px-3 py-2 mt-3" type="button" onClick={logout}>
              Đăng xuất
            </button>
          </>
        )}
      </section>
    </main>
  );
}
