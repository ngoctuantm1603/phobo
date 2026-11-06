import { apiFetch } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useEffect, useState, type FormEvent } from 'react';

export interface AuditRow {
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

export function AuditScreen() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [action, setAction] = useState('');
  const [actorUserId, setActorUserId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    void loadAudit();
  }, []);

  async function loadAudit(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    const query = filters();
    const response = await apiFetch('/api/v1/audit?' + query.toString(), { credentials: 'include' });
    const body = (await response.json()) as { data?: AuditRow[]; error?: { message?: string } };
    if (!response.ok) return setError(body.error?.message ?? 'Không tải được audit log');
    setRows(body.data ?? []);
  }

  function filters(): URLSearchParams {
    const query = new URLSearchParams();
    if (action) query.set('action', action);
    if (actorUserId) query.set('actor_user_id', actorUserId);
    if (from) query.set('from', new Date(from).toISOString());
    if (to) query.set('to', new Date(to).toISOString());
    return query;
  }

  async function exportCsv() {
    setError(null);
    setExporting(true);
    try {
      const response = await apiFetch('/api/v1/audit/export.csv?' + filters().toString());
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(body.error?.message ?? 'Không xuất được audit log');
      }
      const url = URL.createObjectURL(await response.blob());
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'audit.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không xuất được audit log');
    } finally {
      setExporting(false);
    }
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
          <div className="md:col-span-4 flex flex-wrap gap-2">
            <button className="border rounded px-3 py-2" type="submit">
              Lọc
            </button>
            <button
              className="border rounded px-3 py-2"
              type="button"
              onClick={() => void exportCsv()}
              disabled={exporting}
            >
              {exporting ? 'Đang xuất CSV…' : 'Xuất CSV theo bộ lọc'}
            </button>
          </div>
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
                  <td className="p-3 whitespace-nowrap" title={row.createdAt}>
                    {formatDateTime(row.createdAt)}
                  </td>
                  <td className="p-3 font-mono">{row.action}</td>
                  <td className="p-3">
                    {row.actor
                      ? row.actor.email + ' · ' + row.actor.displayName
                      : (row.actorUserId ?? 'system')}
                  </td>
                  <td className="p-3">{row.targetType + (row.targetId ? ':' + row.targetId : '')}</td>
                  <td className="p-3 font-mono text-xs">
                    <details>
                      <summary className="cursor-pointer font-sans text-xs underline">Xem JSON</summary>
                      <pre className="mt-2 max-w-xl overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2">
                        {JSON.stringify(row.payload, null, 2)}
                      </pre>
                    </details>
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

export default AuditScreen;
