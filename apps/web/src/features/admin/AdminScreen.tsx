import { apiFetch } from '../../lib/api';
import { useEffect, useState } from 'react';
import type { Health } from '../../lib/models';
import { ErrorState } from '../../components/ui';
import { formatDateTime } from '../../lib/format';

export interface AdminOutboxRow {
  kind: string;
  aggregateId: string;
  generation: number;
  attempts: number;
  availableAt: string;
  lastError: string | null;
}

export interface AdminFlagRow {
  key: string;
  enabled: boolean;
  payload: unknown;
  scope: 'organization' | 'global' | 'default';
  globalEnabled: boolean;
  globalPayload: unknown;
}

export interface AdminQueueRow {
  name: string;
  waiting: number | null;
  active: number | null;
  failed: number | null;
  delayed: number | null;
}

export function AdminScreen() {
  const [health, setHealth] = useState<Health | null>(null);
  const [outbox, setOutbox] = useState<AdminOutboxRow[]>([]);
  const [flags, setFlags] = useState<AdminFlagRow[]>([]);
  const [queues, setQueues] = useState<AdminQueueRow[]>([]);
  const [queueOutbox, setQueueOutbox] = useState<{ pending: number; stale: number } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    void loadAdmin();
  }, []);

  async function loadAdmin() {
    setMessage(null);
    setLoadError(null);
    try {
      const [healthRes, outboxRes, flagsRes, queuesRes] = await Promise.all([
        apiFetch('/api/v1/admin/health', { credentials: 'include' }),
        apiFetch('/api/v1/admin/outbox?status=pending&limit=50', { credentials: 'include' }),
        apiFetch('/api/v1/admin/flags', { credentials: 'include' }),
        apiFetch('/api/v1/admin/queues', { credentials: 'include' }),
      ]);
      const responses = [healthRes, outboxRes, flagsRes, queuesRes];
      const failed = responses.find((response) => !response.ok);
      if (failed) {
        if (healthRes.ok) setHealth((await healthRes.json()) as Health);
        setLoadError(
          failed.status === 401
            ? 'Cần đăng nhập trước khi mở /admin.'
            : failed.status === 403
              ? 'Bạn không có quyền đọc dữ liệu quản trị.'
              : 'Không tải được dữ liệu quản trị. Vui lòng thử lại.',
        );
        return;
      }
      setHealth((await healthRes.json()) as Health);
      setOutbox(((await outboxRes.json()) as { data: AdminOutboxRow[] }).data);
      setFlags(((await flagsRes.json()) as { data: AdminFlagRow[] }).data);
      const queueBody = (await queuesRes.json()) as {
        data: AdminQueueRow[];
        outbox: { pending: number; stale: number };
      };
      setQueues(queueBody.data);
      setQueueOutbox(queueBody.outbox);
    } catch {
      setLoadError('Không thể kết nối để tải dữ liệu quản trị. Vui lòng thử lại.');
    }
  }

  async function toggleFlag(flag: AdminFlagRow, scope: 'organization' | 'global') {
    const csrf = readCookie('phobo_csrf') ?? '';
    const enabled = scope === 'global' ? !flag.globalEnabled : !flag.enabled;
    const payload = scope === 'global' ? flag.globalPayload : flag.payload;
    if (!window.confirm(`${enabled ? 'Bật' : 'Tắt'} ${flag.key} ở scope ${scope}?`)) return;
    const response = await apiFetch('/api/v1/admin/flags', {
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
        {loadError && (
          <div className="mt-4">
            <ErrorState message={loadError} retry={() => void loadAdmin()} />
          </div>
        )}
        {health && (
          <>
            <section className="mt-6 grid gap-3 md:grid-cols-4">
              <AdminCard title="Status" value={health.status} tone={health.status === 'ok' ? 'ok' : 'warn'} />
              <AdminCard
                title="DB"
                value={`${health.db.ok ? 'OK' : 'FAIL'} · ${health.db.latencyMs}ms`}
                tone={health.db.ok ? 'ok' : 'error'}
              />
              <AdminCard
                title="Redis"
                tone={health.redis.ok === false ? 'error' : health.redis.ok === true ? 'ok' : 'neutral'}
                value={
                  health.redis.ok === null
                    ? 'N/A'
                    : `${health.redis.ok ? 'OK' : 'FAIL'} · ${health.redis.latencyMs}ms`
                }
              />
              <AdminCard
                title="Disk"
                tone={
                  diskHealthError(health)
                    ? 'error'
                    : health.disk.freePct < 10
                      ? 'error'
                      : health.disk.freePct < 20
                        ? 'warn'
                        : 'ok'
                }
                value={diskHealthValue(health)}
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
                      <td>{formatDateTime(worker.lastSeenAt)}</td>
                      <td>{worker.ageSec}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
        <section className="mt-6 rounded-lg border bg-white p-4 overflow-auto">
          <h2 className="font-medium">Queues</h2>
          {queueOutbox && (
            <p className="mt-1 text-xs text-slate-500">
              DB outbox: {queueOutbox.pending} pending · {queueOutbox.stale} stale
            </p>
          )}
          <table className="mt-3 min-w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="p-2">Queue</th>
                <th>Waiting</th>
                <th>Active</th>
                <th>Failed</th>
                <th>Delayed</th>
              </tr>
            </thead>
            <tbody>
              {queues.map((queue) => (
                <tr key={queue.name} className="border-t">
                  <td className="p-2 font-mono">{queue.name}</td>
                  <td>{queue.waiting ?? 'N/A'}</td>
                  <td>{queue.active ?? 'N/A'}</td>
                  <td>{queue.failed ?? 'N/A'}</td>
                  <td>{queue.delayed ?? 'N/A'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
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
                  <td>{formatDateTime(row.availableAt)}</td>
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

export function AdminCard({
  title,
  value,
  tone = 'neutral',
}: {
  title: string;
  value: string;
  tone?: 'neutral' | 'ok' | 'warn' | 'error';
}) {
  const toneClass = {
    neutral: 'border-slate-200',
    ok: 'border-emerald-300 bg-emerald-50',
    warn: 'border-amber-300 bg-amber-50',
    error: 'border-red-300 bg-red-50',
  }[tone];
  return (
    <div className={`rounded-lg border p-4 ${toneClass}`}>
      <div className="text-xs uppercase text-slate-500">{title}</div>
      <div className="mt-1 font-medium">{value}</div>
    </div>
  );
}

export function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}

type HealthWithDiskError = Health & {
  disk: Health['disk'] & { error?: 'MEDIA_PATH_UNAVAILABLE' };
};

export function diskHealthError(health: Health): boolean {
  return (health as HealthWithDiskError).disk.error === 'MEDIA_PATH_UNAVAILABLE';
}

export function diskHealthValue(health: Health): string {
  if (diskHealthError(health)) return 'Không đọc được thư mục media (MEDIA_PATH)';
  return `${health.disk.freePct.toFixed(1)}% · ${formatBytes(health.disk.freeBytes)}`;
}

export function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return value ? decodeURIComponent(value.slice(prefix.length)) : null;
}

export default AdminScreen;
