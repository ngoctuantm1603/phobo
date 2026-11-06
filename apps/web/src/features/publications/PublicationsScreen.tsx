import { apiFetch } from '../../lib/api';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { requireCsrf } from '../meta/MetaConnectionsScreen';
import { useAuth } from '../../lib/auth';
import { PublicationWeekView, mondayOf, weekDays, publicationStatusLabel } from './PublicationWeekView';
import { ConfirmDialog } from '../../components/ui';
import { browserTimezone, formatDate, formatDateTime } from '../../lib/format';
import type { PageRow } from '../pages/PagesScreen';
import type { ContentListRow } from '../content/ContentScreens';
import type { MediaRow } from '../media/MediaScreen';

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
  pausedAt?: string | null;
  renderedPayload?: {
    content_type?: string;
    body?: string | null;
    link?: string | null;
    media?: Array<{ media_id?: string; id?: string; kind?: string; storage_key?: string }>;
    seed_comments?: string[];
  };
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

const publicationStatuses = [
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
] as const;

const needsAttentionFilter = 'needs_review,failed_retryable';
const needsAttentionLimit = 50;

export function PublicationsScreen() {
  const { can } = useAuth();
  const [rows, setRows] = useState<PublicationRow[]>([]);
  const [selected, setSelected] = useState<PublicationRow | null>(null);
  const [status, setStatus] = useState(() => publicationStatusFilterFromSearch(window.location.search));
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
  const [timezone, setTimezone] = useState(() => browserTimezone());
  const [usesBrowserTimezone, setUsesBrowserTimezone] = useState(true);
  const [newScheduleAt, setNewScheduleAt] = useState('');
  const [view, setView] = useState<'week' | 'table'>('week');
  const [weekAnchor, setWeekAnchor] = useState(() => mondayOf(new Date()));
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [confirmRetry, setConfirmRetry] = useState('');
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [pages, setPages] = useState<PageRow[]>([]);
  const [campaigns, setCampaigns] = useState<Array<{ id: string; name: string }>>([]);
  const [approvedContents, setApprovedContents] = useState<ContentListRow[]>([]);
  const [media, setMedia] = useState<MediaRow[]>([]);
  const createKey = useRef(crypto.randomUUID());

  useEffect(() => {
    void loadLookups();
  }, []);

  useEffect(() => {
    void loadRows();
  }, [view, weekAnchor]);

  useEffect(() => {
    if (!rows.some((row) => ['processing', 'queued'].includes(row.status))) return;
    const interval = window.setInterval(() => void loadRows(), 30_000);
    return () => window.clearInterval(interval);
  }, [rows, status, pageId, campaignId, weekAnchor, view]);

  async function loadLookups() {
    const [pagesResponse, campaignsResponse, contentResponse, mediaResponse, organizationResponse] =
      await Promise.all([
        apiFetch('/api/v1/pages', { credentials: 'include' }),
        apiFetch('/api/v1/campaigns?limit=200', { credentials: 'include' }),
        apiFetch('/api/v1/content?status=approved', { credentials: 'include' }),
        apiFetch('/api/v1/media?status=ready', { credentials: 'include' }),
        apiFetch('/api/v1/org', { credentials: 'include' }),
      ]);
    if (pagesResponse.ok) setPages(((await pagesResponse.json()) as { data?: PageRow[] }).data ?? []);
    if (campaignsResponse.ok)
      setCampaigns(
        ((await campaignsResponse.json()) as { data?: Array<{ id: string; name: string }> }).data ?? [],
      );
    if (contentResponse.ok)
      setApprovedContents(((await contentResponse.json()) as { data?: ContentListRow[] }).data ?? []);
    if (mediaResponse.ok) setMedia(((await mediaResponse.json()) as { data?: MediaRow[] }).data ?? []);
    if (organizationResponse.ok) {
      const organization = (await organizationResponse.json()) as { timezone?: string };
      if (organization.timezone) {
        setTimezone(organization.timezone);
        setUsesBrowserTimezone(false);
      }
    }
  }

  async function loadRows(nextCursor?: string) {
    setError(null);
    const baseQuery = new URLSearchParams();
    if (pageId.trim()) baseQuery.set('page_id', pageId.trim());
    if (campaignId.trim()) baseQuery.set('campaign_id', campaignId.trim());
    if (view === 'week') {
      const days = weekDays(weekAnchor);
      baseQuery.set('from', days[0]!.toISOString());
      const until = new Date(days[6]!);
      until.setDate(until.getDate() + 1);
      baseQuery.set('to', until.toISOString());
    } else {
      if (from) baseQuery.set('from', new Date(from).toISOString());
      if (to) baseQuery.set('to', new Date(to + 'T23:59:59').toISOString());
    }
    const statuses = publicationStatusValues(status);
    const requestedStatuses = statuses.length > 1 ? statuses : [statuses[0] ?? ''];
    const results = await Promise.all(
      requestedStatuses.map(async (statusValue) => {
        const query = new URLSearchParams(baseQuery);
        if (statusValue) query.set('status', statusValue);
        if (requestedStatuses.length > 1) query.set('limit', String(needsAttentionLimit));
        if (nextCursor && requestedStatuses.length === 1) query.set('cursor', nextCursor);
        const response = await apiFetch('/api/v1/publications?' + query.toString(), {
          credentials: 'include',
        });
        const result = (await response.json()) as {
          data?: PublicationRow[];
          next_cursor?: string | null;
          error?: { message?: string };
        };
        return { response, result };
      }),
    );
    const failed = results.find(({ response }) => !response.ok);
    if (failed) return setError(failed.result.error?.message ?? 'Không tải được lịch đăng.');
    const merged = Array.from(
      new Map(results.flatMap(({ result }) => result.data ?? []).map((row) => [row.id, row])).values(),
    ).sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
    setRows((current) => (nextCursor && requestedStatuses.length === 1 ? [...current, ...merged] : merged));
    setCursor(requestedStatuses.length === 1 ? (results[0]?.result.next_cursor ?? null) : null);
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
          'Idempotency-Key': createKey.current,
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
      createKey.current = crypto.randomUUID();
      await loadRows();
      if (result.data?.id) await loadDetail(result.data.id);
    } finally {
      setBusy(false);
    }
  }

  const pageNames = Object.fromEntries(pages.map((page) => [page.id, page.name]));
  const campaignNames = Object.fromEntries(campaigns.map((campaign) => [campaign.id, campaign.name]));
  const contentNames = Object.fromEntries(approvedContents.map((content) => [content.id, content.title]));
  const mediaById = Object.fromEntries(media.map((item) => [item.id, item]));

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
              Nội dung đã duyệt
              <select
                className="mt-1 w-full rounded border p-2"
                required
                value={contentItemId}
                onChange={(e) => setContentItemId(e.target.value)}
              >
                <option value="">Chọn nội dung</option>
                {approvedContents.map((content) => (
                  <option key={content.id} value={content.id}>
                    {content.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              Page
              <select
                className="mt-1 w-full rounded border p-2"
                required
                value={newPageId}
                onChange={(e) => setNewPageId(e.target.value)}
              >
                <option value="">Chọn Page</option>
                {pages.map((page) => (
                  <option key={page.id} value={page.id}>
                    {page.name}
                  </option>
                ))}
              </select>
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
                aria-label="Timezone"
                className="mt-1 w-full rounded border p-2"
                value={timezone}
                onChange={(e) => {
                  setTimezone(e.target.value);
                  setUsesBrowserTimezone(false);
                }}
                required
              />
              {usesBrowserTimezone && (
                <span className="mt-1 block text-xs text-slate-500">
                  Lấy theo múi giờ trình duyệt: {timezone}.
                </span>
              )}
            </label>
            <button
              className="rounded border px-4 py-2 md:col-span-2"
              disabled={busy || !timezone || !can('publication.schedule')}
              type="submit"
            >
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
              <option value={needsAttentionFilter}>Cần xử lý</option>
              {publicationStatuses.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              className="rounded border p-2"
              aria-label="Page"
              value={pageId}
              onChange={(e) => setPageId(e.target.value)}
            >
              <option value="">Tất cả Page</option>
              {pages.map((page) => (
                <option key={page.id} value={page.id}>
                  {page.name}
                </option>
              ))}
            </select>
            <select
              className="rounded border p-2"
              aria-label="Campaign"
              value={campaignId}
              onChange={(e) => setCampaignId(e.target.value)}
            >
              <option value="">Tất cả campaign</option>
              {campaigns.map((campaign) => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.name}
                </option>
              ))}
            </select>
            <button className="rounded border p-2" type="submit">
              Lọc
            </button>
          </form>
          {status === needsAttentionFilter && (
            <p className="mt-2 text-xs text-slate-500">
              Cần xử lý: đang hiển thị tối đa {needsAttentionLimit} publication mỗi trạng thái.
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Chế độ xem" className="flex gap-2">
              <button
                type="button"
                className={`rounded border px-3 py-2 text-sm ${view === 'week' ? 'bg-slate-900 text-white' : ''}`}
                aria-pressed={view === 'week'}
                onClick={() => setView('week')}
              >
                Tuần
              </button>
              <button
                type="button"
                className={`rounded border px-3 py-2 text-sm ${view === 'table' ? 'bg-slate-900 text-white' : ''}`}
                aria-pressed={view === 'table'}
                onClick={() => setView('table')}
              >
                Bảng
              </button>
            </div>
            {view === 'week' ? (
              <div className="flex items-center gap-3 text-sm">
                <button
                  type="button"
                  className="rounded border px-3 py-2"
                  onClick={() => {
                    setWeekAnchor((current) => new Date(current.getTime() - 7 * 86400000));
                  }}
                >
                  Tuần trước
                </button>
                <span>
                  {formatDate(weekDays(weekAnchor)[0])} – {formatDate(weekDays(weekAnchor)[6])}
                </span>
                <button
                  type="button"
                  className="rounded border px-3 py-2"
                  onClick={() => {
                    setWeekAnchor((current) => new Date(current.getTime() + 7 * 86400000));
                  }}
                >
                  Tuần sau
                </button>
              </div>
            ) : (
              <div className="flex gap-2 text-sm">
                <label>
                  Từ{' '}
                  <input
                    className="rounded border p-2"
                    type="date"
                    value={from}
                    onChange={(event) => setFrom(event.target.value)}
                  />
                </label>
                <label>
                  Đến{' '}
                  <input
                    className="rounded border p-2"
                    type="date"
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                  />
                </label>
              </div>
            )}
          </div>
          {view === 'week' && (
            <div className="mt-4">
              <PublicationWeekView
                rows={rows}
                anchor={weekAnchor}
                pageNames={pageNames}
                campaignNames={campaignNames}
                onSelect={(id) => void loadDetail(id)}
              />
            </div>
          )}
          {view === 'table' && (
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
                      <td className="p-3 whitespace-nowrap">{formatDateTime(row.scheduledAt)}</td>
                      <td className="p-3">{pageNames[row.facebookPageId] ?? 'Page không xác định'}</td>
                      <td className="p-3">{publicationStatusLabel(row)}</td>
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
          )}
          {view === 'table' && cursor && (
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
              Trạng thái: <strong>{publicationStatusLabel(selected)}</strong> · Generation{' '}
              {selected.generation}
            </p>
            <p className="mt-1 text-sm text-slate-600">
              Page: <strong>{pageNames[selected.facebookPageId] ?? 'Page không xác định'}</strong>
              {selected.campaignId ? (
                <>
                  {' '}
                  · Campaign:{' '}
                  <strong>{campaignNames[selected.campaignId] ?? 'Campaign không xác định'}</strong>
                </>
              ) : null}
              {' · '}Nội dung:{' '}
              <strong>{contentNames[selected.contentItemId] ?? 'Nội dung không xác định'}</strong>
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
              {selected.status === 'scheduled' && can('publication.pause') && (
                <>
                  {!selected.pausedAt && (
                    <button
                      disabled={busy}
                      className="rounded border p-2"
                      onClick={() => void mutate(selected.id, 'pause')}
                    >
                      Tạm dừng
                    </button>
                  )}
                  {selected.pausedAt && (
                    <button
                      disabled={busy}
                      className="rounded border p-2"
                      onClick={() => void mutate(selected.id, 'resume')}
                    >
                      Tiếp tục
                    </button>
                  )}
                </>
              )}
              {can('publication.cancel') &&
                ['scheduled', 'failed_retryable', 'needs_review'].includes(selected.status) && (
                  <button
                    disabled={busy}
                    className="rounded border p-2"
                    onClick={() => setConfirmCancelId(selected.id)}
                  >
                    Hủy
                  </button>
                )}
              {selected.status === 'failed_retryable' && can('publication.schedule') && (
                <button
                  disabled={busy}
                  className="rounded border p-2"
                  onClick={() => void mutate(selected.id, 'retry')}
                >
                  Thử lại
                </button>
              )}
              {selected.status === 'needs_review' && can('publication.retry_anyway') && (
                <button
                  disabled={busy}
                  className="rounded border border-amber-400 p-2"
                  onClick={() => setWarningId(selected.id)}
                >
                  Retry anyway
                </button>
              )}
            </div>
            {can('publication.reschedule') && ['scheduled', 'failed_retryable'].includes(selected.status) && (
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
            <h3 className="mt-5 font-medium">Payload đóng băng</h3>
            <FrozenPublicationPayload payload={selected.renderedPayload} mediaById={mediaById} />
            <h3 className="mt-5 font-medium">Các lần thử đăng</h3>
            <div className="mt-2 overflow-auto">
              <table className="min-w-full text-left text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="p-2">Lần</th>
                    <th className="p-2">Kết quả</th>
                    <th className="p-2">Mã lỗi Meta</th>
                    <th className="p-2">Thời gian</th>
                    <th className="p-2">Thông tin</th>
                  </tr>
                </thead>
                <tbody>
                  {(selected.attempts ?? []).map((attempt) => (
                    <tr key={attempt.id} className="border-b">
                      <td className="p-2">{attempt.attemptNo}</td>
                      <td className="p-2">{attempt.outcome}</td>
                      <td className="p-2 font-mono text-xs">
                        {attemptErrorCode(attempt.responseSummary) ?? '—'}
                      </td>
                      <td className="p-2 whitespace-nowrap">{formatDateTime(attempt.createdAt)}</td>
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
                Page. Chỉ tiếp tục sau khi kiểm tra thủ công. Nhập RETRY để xác nhận.
              </p>
              <input
                className="mt-3 w-full rounded border p-2"
                aria-label="Nhập RETRY xác nhận đăng lại"
                value={confirmRetry}
                onChange={(event) => setConfirmRetry(event.target.value)}
                placeholder="RETRY"
              />
              <div className="mt-5 flex justify-end gap-3">
                <button
                  className="rounded border px-4 py-2"
                  disabled={busy}
                  onClick={() => {
                    setWarningId(null);
                    setConfirmRetry('');
                  }}
                >
                  Quay lại
                </button>
                <button
                  className="rounded border border-red-500 px-4 py-2 text-red-700"
                  disabled={busy || confirmRetry !== 'RETRY'}
                  onClick={() => void mutate(warningId, 'retry-anyway')}
                >
                  Tôi hiểu, vẫn đăng lại
                </button>
              </div>
            </div>
          </div>
        )}
        <ConfirmDialog
          open={Boolean(confirmCancelId)}
          title="Xác nhận hủy publication"
          message="Publication sẽ bị hủy và không còn được đăng theo lịch hiện tại."
          onCancel={() => setConfirmCancelId(null)}
          onConfirm={() => {
            const id = confirmCancelId;
            setConfirmCancelId(null);
            if (id) void mutate(id, 'cancel');
          }}
        />
      </div>
    </main>
  );
}

export function toLocalDatetime(value: string): string {
  const d = new Date(value);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function attemptErrorCode(summary: unknown): string | null {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return null;
  const record = summary as Record<string, unknown>;
  for (const key of ['provider_error_code', 'error_code', 'code']) {
    const value = record[key];
    if (typeof value === 'string' || typeof value === 'number') return String(value);
  }
  return null;
}

export function FrozenPublicationPayload({
  payload,
  mediaById = {},
}: {
  payload?: PublicationRow['renderedPayload'];
  mediaById?: Record<string, MediaRow>;
}) {
  if (!payload) return <p className="mt-2 text-sm text-slate-500">Không có payload.</p>;
  const media = payload.media ?? [];
  return (
    <div className="mt-2 space-y-3 rounded border bg-slate-50 p-3 text-sm">
      <div>
        <span className="font-medium">Loại:</span> {payload.content_type ?? '—'}
      </div>
      {payload.body && <p className="whitespace-pre-wrap">{payload.body}</p>}
      {payload.link && (
        <a className="break-all underline" href={payload.link} target="_blank" rel="noreferrer">
          {payload.link}
        </a>
      )}
      {media.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-3">
          {media.map((item, index) => {
            const mediaId = item.media_id ?? item.id;
            const mediaInfo = mediaId ? mediaById[mediaId] : undefined;
            return (
              <div
                className="rounded border bg-white p-2"
                key={mediaId ?? `${item.storage_key ?? 'media'}:${index}`}
                title={mediaId ? `Media ID: ${mediaId}` : undefined}
              >
                {mediaId ? (
                  <img
                    className="h-24 w-full rounded object-cover"
                    src={`/api/v1/media/${encodeURIComponent(mediaId)}/thumbnail`}
                    alt={mediaInfo?.original_name ?? `Media ${index + 1}`}
                    loading="lazy"
                  />
                ) : null}
                <div className="mt-1 truncate text-xs font-medium">
                  {mediaInfo?.original_name ?? `Media ${index + 1}`}
                </div>
                {mediaInfo ? (
                  <div className="text-[11px] text-slate-500">
                    {formatPublicationBytes(Number(mediaInfo.size_bytes))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      {(payload.seed_comments?.length ?? 0) > 0 && (
        <div>
          <div className="font-medium">Seed comments</div>
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            {payload.seed_comments!.map((comment, index) => (
              <li key={`${index}:${comment}`}>{comment}</li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

export function formatPublicationBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function publicationStatusFilterFromSearch(search: string): string {
  const raw = new URLSearchParams(search).get('status') ?? '';
  const valid = publicationStatusValues(raw);
  return valid.join(',');
}

export function publicationStatusValues(value: string): string[] {
  const allowed = new Set<string>(publicationStatuses);
  return [
    ...new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => allowed.has(item)),
    ),
  ];
}

export default PublicationsScreen;
