import { useEffect, useState } from 'react';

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

  useEffect(() => {
    fetch('/api/v1/admin/health')
      .then((r) => r.json() as Promise<Health>)
      .then(setHealth)
      .catch((e: Error) => setError(e.message));
  }, []);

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
    </main>
  );
}
