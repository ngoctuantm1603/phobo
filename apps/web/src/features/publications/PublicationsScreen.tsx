import { apiFetch } from '../../lib/api';
import { useEffect, useState, type FormEvent } from 'react';
import { requireCsrf } from '../meta/MetaConnectionsScreen';

export interface PublicationRow {
  id: string;
  status: string;
  facebookPageId: string;
  contentItemId: string;
  campaignId: string | null;
  scheduledAt: string;
  publishedAt: string | null;
  providerPermalink: string | null;
  provider_processing?: boolean;
  generation: number;
  needsReviewReason: string | null;
  attempts?: PublicationAttemptRow[];
  seedComments?: Array<{ id: string; status: string; error: string | null }>;
}

export interface PublicationAttemptRow {
  id: string;
  attemptNo: number;
  outcome: string;
  createdAt?: string;
  startedAt?: string;
  requestSummary?: unknown;
  responseSummary?: unknown;
}

export function PublicationsScreen() {
  const [rows, setRows] = useState<PublicationRow[]>([]);
  const [selected, setSelected] = useState<PublicationRow | null>(null);
  const [status, setStatus] = useState('');
  const [pageId, setPageId] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [warningId, setWarningId] = useState<string | null>(null);
  const [contentItemId, setContentItemId] = useState('');
  const [newPageId, setNewPageId] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [newScheduleAt, setNewScheduleAt] = useState('');

  useEffect(() => {
    void loadRows();
  }, []);

  async function loadRows(nextCursor?: string) {
    setError(null);
    const query = new URLSearchParams();
    if (status) query.set('status', status);
    if (pageId.trim()) query.set('page_id', pageId.trim());
    if (campaignId.trim()) query.set('campaign_id', campaignId.trim());
    if (nextCursor) query.set('cursor', nextCursor);
    const response = await apiFetch('/api/v1/publications?' + query.toString(), { credentials: 'include' });
    const result = (await response.json()) as {
      data?: PublicationRow[];
      next_cursor?: string | null;
      error?: { message?: string };
    };
    if (!response.ok) return setError(result.error?.message ?? 'Không tải được lịch đăng.');
    setRows(result.data ?? []);
    setCursor(result.next_cursor ?? null);
  }

  async function loadDetail(id: string) {
    const response = await apiFetch('/api/v1/publications/' + encodeURIComponent(id), {
      credentials: 'include',
    });
    const result = (await response.json()) as {
      data?: PublicationRow;
      error?: { message?: string };
    };
    if (!response.ok || !result.data) {
      setError(result.error?.message ?? 'Không tải được chi tiết publication.');
      return;
    }
    setSelected(result.data);
    setNewScheduleAt(toLocalDatetime(result.data.scheduledAt));
  }

  async function mutate(id: string, action: string, payload?: object) {
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await apiFetch('/api/v1/publications/' + encodeURIComponent(id) + '/' + action, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'x-csrf-token': csrf,
          ...(payload ? { 'content-type': 'application/json' } : {}),
        },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
      const result = (await response.json()) as {
        warning?: string;
        error?: { code?: string; message?: string };
      };
      if (!response.ok) {
        setError(
          (result.error?.code ? result.error.code + ': ' : '') +
            (result.error?.message ?? 'Thao tác thất bại.'),
        );
        return;
      }
      setNotice(
        result.warning === 'MAY_DUPLICATE'
          ? 'Đã lên lịch lại. Có nguy cơ đăng trùng.'
          : 'Đã cập nhật publication.',
      );
      setWarningId(null);
      await Promise.all([loadRows(), loadDetail(id)]);
    } finally {
      setBusy(false);
    }
  }

  async function createPublication(e: FormEvent) {
    e.preventDefault();
    const csrf = requireCsrf(setError);
    if (!csrf || !scheduledAt) return;
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch('/api/v1/publications', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'x-csrf-token': csrf,
          'content-type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          page_id: newPageId.trim(),
          content_item_id: contentItemId.trim(),
          scheduled_at: new Date(scheduledAt).toISOString(),
          timezone,
        }),
      });
      const result = (await response.json()) as {
        data?: { id: string };
        error?: { message?: string };
      };
      if (!response.ok) return setError(result.error?.message ?? 'Không tạo được lịch đăng.');
      setNotice('Đã tạo lịch đăng.');
      await loadRows();
      if (result.data?.id) await loadDetail(result.data.id);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold">Lịch đăng bài</h1>
            <p className="mt-1 text-sm text-slate-600">
              Theo dõi trạng thái, xử lý lỗi và lịch sử các lần đăng.
            </p>
          </div>
          <div className="flex gap-4 text-sm">
            <a className="underline" href="/content">
              Nội dung
            </a>
            <a className="underline" href="/">
              Trang chính
            </a>
          </div>
        </header>
        {error && (
          <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="mt-4 rounded border bg-white p-3 text-sm">
            {notice}
          </p>
        )}
        <section className="mt-6 rounded-xl border bg-white p-5">
          <h2 className="font-semibold">Lên lịch một bài</h2>
          <form className="mt-3 grid gap-3 md:grid-cols-2" onSubmit={createPublication}>
            <label className="text-sm">
              Content item ID
              <input
                className="mt-1 w-full rounded border p-2"
                required
                value={contentItemId}
                onChange={(e) => setContentItemId(e.target.value)}
              />
            </label>
            <label className="text-sm">
              Facebook Page ID
              <input
                className="mt-1 w-full rounded border p-2"
                required
                value={newPageId}
                onChange={(e) => setNewPageId(e.target.value)}
              />
            </label>
            <label className="text-sm">
              Thời gian đăng
              <input
                className="mt-1 w-full rounded border p-2"
                type="datetime-local"
                required
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
              />
            </label>
            <label className="text-sm">
              Timezone
              <input
                className="mt-1 w-full rounded border p-2"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
              />
            </label>
            <button className="rounded border px-4 py-2 md:col-span-2" disabled={busy} type="submit">
              Tạo publication
            </button>
          </form>
        </section>
        <section className="mt-6 rounded-xl border bg-white p-5">
          <form
            className="grid gap-3 md:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              void loadRows();
            }}
          >
            <select
              className="rounded border p-2"
              aria-label="Trạng thái"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">Tất cả trạng thái</option>
              {[
                'scheduled',
                'queued',
                'processing',
                'published',
                'failed_retryable',
                'failed_permanent',
                'unknown',
                'reconciling',
                'needs_review',
                'cancelled',
              ].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <input
              className="rounded border p-2"
              placeholder="Page ID"
              value={pageId}
              onChange={(e) => setPageId(e.target.value)}
            />
            <input
              className="rounded border p-2"
              placeholder="Campaign ID"
              value={campaignId}
              onChange={(e) => setCampaignId(e.target.value)}
            />
            <button className="rounded border p-2" type="submit">
              Lọc
            </button>
          </form>
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b">
                  <th className="p-3">Thời gian</th>
                  <th className="p-3">Page</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-b">
                    <td className="p-3 whitespace-nowrap">{new Date(row.scheduledAt).toLocaleString()}</td>
                    <td className="p-3 font-mono text-xs">{row.facebookPageId}</td>
                    <td className="p-3">{row.status}</td>
                    <td className="p-3">
                      <button className="underline" onClick={() => void loadDetail(row.id)}>
                        Chi tiết
                      </button>
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td className="p-4 text-slate-500" colSpan={4}>
                      Không có publication phù hợp.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {cursor && (
            <button className="mt-3 rounded border px-3 py-2" onClick={() => void loadRows(cursor)}>
              Trang tiếp
            </button>
          )}
        </section>
        {selected && (
          <section className="mt-6 rounded-xl border bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold">Chi tiết publication</h2>
                <p className="mt-1 break-all font-mono text-xs">{selected.id}</p>
              </div>
              <button className="text-sm underline" onClick={() => setSelected(null)}>
                Đóng
              </button>
            </div>
            <p className="mt-3 text-sm">
              Trạng thái: <strong>{selected.status}</strong> · Generation {selected.generation}
            </p>
            {selected.needsReviewReason && (
              <p className="mt-2 text-sm text-amber-700">Cần kiểm tra: {selected.needsReviewReason}</p>
            )}
            {selected.provider_processing && (
              <p role="status" className="mt-2 text-sm text-slate-700">
                Đã gửi video tới Meta. Meta đang xử lý video; liên kết bài đăng sẽ xuất hiện khi có sẵn.
              </p>
            )}
            {selected.providerPermalink && (
              <a
                className="mt-2 block break-all text-sm underline"
                href={selected.providerPermalink}
                target="_blank"
                rel="noreferrer"
              >
                Xem bài trên Facebook
              </a>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {selected.status === 'scheduled' && (
                <>
                  <button
                    disabled={busy}
                    className="rounded border p-2"
                    onClick={() => void mutate(selected.id, 'pause')}
                  >
                    Tạm dừng
                  </button>
                  <button
                    disabled={busy}
                    className="rounded border p-2"
                    onClick={() => void mutate(selected.id, 'resume')}
                  >
                    Tiếp tục
                  </button>
                </>
              )}
              {['scheduled', 'failed_retryable', 'needs_review'].includes(selected.status) && (
                <button
                  disabled={busy}
                  className="rounded border p-2"
                  onClick={() => void mutate(selected.id, 'cancel')}
                >
                  Hủy
                </button>
              )}
              {selected.status === 'failed_retryable' && (
                <button
                  disabled={busy}
                  className="rounded border p-2"
                  onClick={() => void mutate(selected.id, 'retry')}
                >
                  Thử lại
                </button>
              )}
              {selected.status === 'needs_review' && (
                <button
                  disabled={busy}
                  className="rounded border border-amber-400 p-2"
                  onClick={() => setWarningId(selected.id)}
                >
                  Retry anyway
                </button>
              )}
            </div>
            {['scheduled', 'failed_retryable'].includes(selected.status) && (
              <form
                className="mt-4 flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (newScheduleAt)
                    void mutate(selected.id, 'reschedule', {
                      scheduled_at: new Date(newScheduleAt).toISOString(),
                    });
                }}
              >
                <label className="text-sm">
                  Dời lịch
                  <input
                    className="mt-1 block rounded border p-2"
                    type="datetime-local"
                    value={newScheduleAt}
                    onChange={(e) => setNewScheduleAt(e.target.value)}
                  />
                </label>
                <button className="rounded border p-2" disabled={busy || !newScheduleAt} type="submit">
                  Lưu lịch mới
                </button>
              </form>
            )}
            <h3 className="mt-5 font-medium">Các lần thử đăng</h3>
            <div className="mt-2 overflow-auto">
              <table className="min-w-full text-left text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="p-2">Lần</th>
                    <th className="p-2">Kết quả</th>
                    <th className="p-2">Thông tin</th>
                  </tr>
                </thead>
                <tbody>
                  {(selected.attempts ?? []).map((attempt) => (
                    <tr key={attempt.id} className="border-b">
                      <td className="p-2">{attempt.attemptNo}</td>
                      <td className="p-2">{attempt.outcome}</td>
                      <td className="p-2 font-mono text-xs">
                        {JSON.stringify(attempt.responseSummary ?? {})}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 className="mt-5 font-medium">Seed comments</h3>
            <p className="mt-2 text-sm text-slate-600">
              {(selected.seedComments ?? []).map((comment) => comment.status).join(', ') || 'Chưa có'}
            </p>
          </section>
        )}
        {warningId && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Cảnh báo đăng trùng"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          >
            <div className="w-full max-w-lg rounded-xl bg-white p-6 shadow-lg">
              <h2 className="text-lg font-semibold">Có thể đăng trùng bài</h2>
              <p className="mt-2 text-sm">
                Hệ thống không xác nhận được kết quả trước đó. Retry anyway có thể tạo thêm bài đăng trên
                Page. Chỉ tiếp tục sau khi kiểm tra thủ công.
              </p>
              <div className="mt-5 flex justify-end gap-3">
                <button
                  className="rounded border px-4 py-2"
                  disabled={busy}
                  onClick={() => setWarningId(null)}
                >
                  Quay lại
                </button>
                <button
                  className="rounded border border-red-500 px-4 py-2 text-red-700"
                  disabled={busy}
                  onClick={() => void mutate(warningId, 'retry-anyway')}
                >
                  Tôi hiểu, vẫn đăng lại
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

export function toLocalDatetime(value: string): string {
  const d = new Date(value);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export default PublicationsScreen;
