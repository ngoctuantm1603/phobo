import { apiFetch } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useEffect, useMemo, useState, type FormEvent } from 'react';

type InsightMetric = 'followers_count' | 'post_engagements' | 'media_views' | 'media_views_unique';
type Granularity = 'day' | 'week' | 'month';

const METRICS: Array<{ value: InsightMetric; label: string }> = [
  { value: 'followers_count', label: 'Followers' },
  { value: 'post_engagements', label: 'Post engagements' },
  { value: 'media_views', label: 'Media views' },
  { value: 'media_views_unique', label: 'Media views unique' },
];

interface PickerPage {
  id: string;
  name: string;
  status: string;
  brandId: string | null;
  groupIds: string[];
}

interface PickerGroup {
  id: string;
  name: string;
}

interface PickerBrand {
  id: string;
  name: string;
}

interface InsightPoint {
  date: string;
  value: number;
}

interface InsightPageView {
  pageId: string;
  name: string;
  followers: number | null;
  series: Partial<Record<InsightMetric, InsightPoint[]>>;
  totals: Partial<Record<InsightMetric, number>>;
}

interface CompareRow {
  pageId: string;
  name: string;
  current: number | null;
  previous: number | null;
  changePercent: number | null;
}

type CompareSortKey = 'name' | 'current' | 'previous' | 'changePercent';

interface SyncRunView {
  id: string;
  pageId: string;
  rangeStart: string;
  rangeEnd: string;
  status: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

interface TrendLine {
  key: string;
  label: string;
  points: InsightPoint[];
  color: string;
}

const CHART_COLORS = ['#2563eb', '#dc2626', '#059669', '#7c3aed', '#d97706', '#0891b2', '#4f46e5', '#be123c'];

export default function InsightsScreen() {
  const [pages, setPages] = useState<PickerPage[]>([]);
  const [groups, setGroups] = useState<PickerGroup[]>([]);
  const [brands, setBrands] = useState<PickerBrand[]>([]);
  const [pageIds, setPageIds] = useState<string[]>([]);
  const [groupId, setGroupId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [metrics, setMetrics] = useState<InsightMetric[]>(['followers_count', 'post_engagements']);
  const [from, setFrom] = useState(() => dateInputDaysAgo(29));
  const [to, setTo] = useState(() => dateInputDaysAgo(0));
  const [granularity, setGranularity] = useState<Granularity>('day');
  const [insightPages, setInsightPages] = useState<InsightPageView[]>([]);
  const [comparison, setComparison] = useState<CompareRow[]>([]);
  const [syncRuns, setSyncRuns] = useState<SyncRunView[]>([]);
  const [syncPageId, setSyncPageId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [compareSort, setCompareSort] = useState<{ key: CompareSortKey; direction: 'asc' | 'desc' }>({
    key: 'current',
    direction: 'desc',
  });
  const [syncProgress, setSyncProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    void loadPickers();
    void loadDashboard();
  }, []);

  useEffect(() => {
    if (!syncPageId) {
      setSyncRuns([]);
      return;
    }
    void loadSyncRuns(syncPageId);
  }, [syncPageId]);

  const trendLines = useMemo(() => makeTrendLines(insightPages, metrics), [insightPages, metrics]);
  const sortedComparison = useMemo(
    () => sortComparisonRows(comparison, compareSort.key, compareSort.direction),
    [comparison, compareSort],
  );

  async function loadPickers() {
    const [pagesResponse, groupsResponse, brandsResponse] = await Promise.all([
      apiFetch('/api/v1/pages', { credentials: 'include' }),
      apiFetch('/api/v1/page-groups', { credentials: 'include' }),
      apiFetch('/api/v1/org/brands', { credentials: 'include' }),
    ]);
    if (pagesResponse.ok) {
      const body = await pagesResponse.json();
      const nextPages = normalizePickerPages(body);
      setPages(nextPages);
      setSyncPageId((current) => current || nextPages[0]?.id || '');
    }
    if (groupsResponse.ok) setGroups(normalizeNamedRows(await groupsResponse.json()));
    if (brandsResponse.ok) setBrands(normalizeNamedRows(await brandsResponse.json()));
  }

  async function loadDashboard(event?: FormEvent) {
    event?.preventDefault();
    if (!validateRange()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const pageQuery = dashboardQuery();
      const compareQuery = compareParams();
      const [pagesResponse, compareResponse] = await Promise.all([
        apiFetch('/api/v1/insights/pages?' + pageQuery.toString(), { credentials: 'include' }),
        apiFetch('/api/v1/insights/compare?' + compareQuery.toString(), { credentials: 'include' }),
      ]);
      const pagesBody = await safeJson(pagesResponse);
      const compareBody = await safeJson(compareResponse);
      if (!pagesResponse.ok) {
        setError(apiError(pagesBody, 'Không tải được insights.'));
        return;
      }
      if (!compareResponse.ok) {
        setError(apiError(compareBody, 'Không tải được bảng so sánh.'));
        return;
      }
      setInsightPages(normalizeInsightPages(pagesBody));
      setComparison(normalizeCompareRows(compareBody));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tải được insights.');
    } finally {
      setBusy(false);
    }
  }

  function dashboardQuery(): URLSearchParams {
    const query = new URLSearchParams();
    if (pageIds.length) query.set('page_ids', pageIds.join(','));
    if (groupId) query.set('group_id', groupId);
    if (brandId) query.set('brand_id', brandId);
    for (const metric of metrics) query.append('metric[]', metric);
    query.set('from', from);
    query.set('to', to);
    query.set('granularity', granularity);
    return query;
  }

  function compareParams(): URLSearchParams {
    const query = new URLSearchParams();
    if (pageIds.length) query.set('page_ids', pageIds.join(','));
    if (groupId) query.set('group_id', groupId);
    if (brandId) query.set('brand_id', brandId);
    query.set('metric', metrics[0] ?? 'followers_count');
    query.set('from', from);
    query.set('to', to);
    query.set('vs', 'previous_period');
    return query;
  }

  function validateRange(): boolean {
    if (!from || !to || from > to) {
      setError('Khoảng ngày không hợp lệ: from phải nhỏ hơn hoặc bằng to.');
      return false;
    }
    if (metrics.length === 0) {
      setError('Chọn ít nhất một metric.');
      return false;
    }
    return true;
  }

  async function requestSync() {
    if (!validateRange()) return;
    if (inclusiveDayCount(from, to) > 90) {
      setError('Sync thủ công tối đa 90 ngày. Hãy thu hẹp khoảng ngày.');
      return;
    }
    const csrf = readCookie('phobo_csrf');
    if (!csrf) {
      setError('Thiếu CSRF token. Hãy đăng nhập lại rồi thử lại.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const filteredIds = pages
        .filter(
          (page) => (!groupId || page.groupIds.includes(groupId)) && (!brandId || page.brandId === brandId),
        )
        .map((page) => page.id);
      const syncPageIds = pageIds.length
        ? pageIds
        : groupId || brandId
          ? filteredIds
          : pages.map((page) => page.id);
      if (!pageIds.length && (groupId || brandId) && syncPageIds.length === 0) {
        setError('Bộ lọc nhóm/brand hiện không có Page nào để sync.');
        return;
      }
      if (syncPageIds.length > 50) {
        setError('Mỗi lần Sync tối đa 50 Page. Hãy chọn hoặc lọc bớt Page.');
        return;
      }
      setSyncProgress({ done: 0, total: syncPageIds.length });
      const response = await apiFetch('/api/v1/insights/sync', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({
          page_ids: syncPageIds,
          since: from,
          until: to,
        }),
      });
      const body = await safeJson(response);
      if (!response.ok) {
        setError(
          apiError(
            body,
            response.status === 409 ? 'Page vừa sync gần đây, hãy thử lại sau.' : 'Không enqueue được sync.',
          ),
        );
        return;
      }
      const runIds = extractStringArray(body, ['runIds', 'run_ids']);
      setSyncProgress({ done: runIds.length, total: syncPageIds.length });
      setNotice(runIds.length ? `Đã yêu cầu sync ${runIds.length} run.` : 'Đã yêu cầu sync insights.');
      if (syncPageId) await loadSyncRuns(syncPageId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không enqueue được sync.');
    } finally {
      setBusy(false);
    }
  }

  async function exportXlsx() {
    if (!validateRange()) return;
    setExporting(true);
    setError(null);
    try {
      const response = await apiFetch('/api/v1/insights/export.xlsx?' + dashboardQuery().toString(), {
        credentials: 'include',
      });
      if (!response.ok) {
        const body = await safeJson(response);
        setError(
          apiError(
            body,
            response.status === 413 ? 'Export vượt giới hạn 50 Page × 366 ngày.' : 'Không export được XLSX.',
          ),
        );
        return;
      }
      const blob = await response.blob();
      const disposition = response.headers.get('content-disposition');
      const filename = filenameFromDisposition(disposition) ?? `insights-${from}-${to}.xlsx`;
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(href);
      setNotice('Đã tải file XLSX.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không export được XLSX.');
    } finally {
      setExporting(false);
    }
  }

  async function loadSyncRuns(pageId: string) {
    try {
      const response = await apiFetch('/api/v1/insights/sync-runs?page_id=' + encodeURIComponent(pageId), {
        credentials: 'include',
      });
      const body = await safeJson(response);
      if (!response.ok) {
        setError(apiError(body, 'Không tải được lịch sử sync.'));
        return;
      }
      setSyncRuns(normalizeSyncRuns(body));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tải được lịch sử sync.');
    }
  }

  function toggleMetric(metric: InsightMetric) {
    setMetrics((current) =>
      current.includes(metric) ? current.filter((value) => value !== metric) : [...current, metric],
    );
  }

  function togglePage(id: string) {
    setPageIds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }

  function applyPreset(days: 7 | 30 | 90) {
    setFrom(dateInputDaysAgo(days - 1));
    setTo(dateInputDaysAgo(0));
  }

  function toggleCompareSort(key: CompareSortKey) {
    setCompareSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc',
    }));
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Insights</h1>
            <p className="mt-1 text-sm text-slate-600">
              Dashboard chỉ hiển thị Page actor được grant view; sync/export tiếp tục được kiểm tra quyền ở
              API.
            </p>
          </div>
          <div className="flex gap-4 text-sm">
            <a className="underline" href="/pages">
              Pages
            </a>
            <a className="underline" href="/">
              Trang chính
            </a>
          </div>
        </header>

        {error && (
          <p className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}
        {notice && <p className="mt-4 rounded border border-green-200 bg-green-50 p-3 text-sm">{notice}</p>}

        <section className="mt-6 rounded-xl border bg-white p-5">
          <form className="space-y-4" onSubmit={loadDashboard}>
            <div className="flex flex-wrap gap-2" aria-label="Khoảng ngày nhanh">
              {[7, 30, 90].map((days) => (
                <button
                  key={days}
                  className="rounded border px-3 py-1 text-sm"
                  type="button"
                  onClick={() => applyPreset(days as 7 | 30 | 90)}
                >
                  {days} ngày
                </button>
              ))}
            </div>
            <div className="grid gap-3 md:grid-cols-5">
              <label className="text-sm">
                Từ ngày
                <input
                  className="mt-1 w-full rounded border p-2"
                  type="date"
                  value={from}
                  onChange={(event) => setFrom(event.target.value)}
                />
              </label>
              <label className="text-sm">
                Đến ngày
                <input
                  className="mt-1 w-full rounded border p-2"
                  type="date"
                  value={to}
                  onChange={(event) => setTo(event.target.value)}
                />
              </label>
              <label className="text-sm">
                Granularity
                <select
                  className="mt-1 w-full rounded border p-2"
                  value={granularity}
                  onChange={(event) => setGranularity(event.target.value as Granularity)}
                >
                  <option value="day">Ngày</option>
                  <option value="week">Tuần</option>
                  <option value="month">Tháng</option>
                </select>
              </label>
              <label className="text-sm">
                Nhóm Page
                <select
                  className="mt-1 w-full rounded border p-2"
                  value={groupId}
                  onChange={(event) => setGroupId(event.target.value)}
                >
                  <option value="">Tất cả nhóm</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                Brand
                <select
                  className="mt-1 w-full rounded border p-2"
                  value={brandId}
                  onChange={(event) => setBrandId(event.target.value)}
                >
                  <option value="">Tất cả brand</option>
                  {brands.map((brand) => (
                    <option key={brand.id} value={brand.id}>
                      {brand.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <div className="text-sm font-medium">Page trực tiếp</div>
                <div className="mt-2 grid max-h-48 gap-2 overflow-auto rounded border p-2 sm:grid-cols-2">
                  {pages.map((page) => (
                    <label className="flex items-center gap-2 text-sm" key={page.id}>
                      <input
                        type="checkbox"
                        checked={pageIds.includes(page.id)}
                        onChange={() => togglePage(page.id)}
                      />
                      <span className="truncate">
                        {page.name} · {page.status}
                      </span>
                    </label>
                  ))}
                  {pages.length === 0 && (
                    <span className="text-sm text-slate-500">Không có Page được phép xem.</span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-sm font-medium">Metrics</div>
                <div className="mt-2 grid gap-2 rounded border p-2 sm:grid-cols-2">
                  {METRICS.map((metric) => (
                    <label className="flex items-center gap-2 text-sm" key={metric.value}>
                      <input
                        type="checkbox"
                        checked={metrics.includes(metric.value)}
                        onChange={() => toggleMetric(metric.value)}
                      />
                      {metric.label}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-xs text-slate-500">Bảng compare dùng metric đầu tiên đang chọn.</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button className="rounded border px-4 py-2 text-sm" disabled={busy} type="submit">
                {busy ? 'Đang tải...' : 'Áp dụng bộ lọc'}
              </button>
              <button
                className="rounded border px-4 py-2 text-sm"
                disabled={busy}
                type="button"
                onClick={() => void requestSync()}
              >
                Sync thủ công
              </button>
              <button
                className="rounded border px-4 py-2 text-sm"
                disabled={exporting}
                type="button"
                onClick={() => void exportXlsx()}
              >
                {exporting ? 'Đang export...' : 'Export XLSX'}
              </button>
            </div>
            {syncProgress && (
              <div className="text-xs text-slate-600" role="status">
                Sync: {syncProgress.done}/{syncProgress.total} Page đã được xếp hàng.
                <progress
                  className="ml-2 align-middle"
                  max={Math.max(syncProgress.total, 1)}
                  value={syncProgress.done}
                />
              </div>
            )}
          </form>
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-medium">Xu hướng</h2>
              <p className="mt-1 text-xs text-slate-500">
                {insightPages.length} Page sau grant/filter · {trendLines.length} series
              </p>
            </div>
            <div className="text-xs text-slate-500">
              {from} → {to}
            </div>
          </div>
          <div className="mt-4 overflow-x-auto">
            <TrendChart lines={trendLines} />
          </div>
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <h2 className="font-medium">Tổng hợp theo Page</h2>
          <div className="mt-3 overflow-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-2">Page</th>
                  <th className="p-2">Followers</th>
                  {metrics.map((metric) => (
                    <th className="p-2" key={metric}>
                      {metric}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {insightPages.map((page) => (
                  <tr className="border-b" key={page.pageId}>
                    <td className="p-2">
                      {page.name}
                      <div className="font-mono text-[11px] text-slate-400">{page.pageId}</div>
                    </td>
                    <td className="p-2">{formatMetric(page.followers)}</td>
                    {metrics.map((metric) => (
                      <td className="p-2" key={metric}>
                        {formatMetric(page.totals[metric] ?? null)}
                      </td>
                    ))}
                  </tr>
                ))}
                {insightPages.length === 0 && (
                  <tr>
                    <td className="p-3 text-slate-500" colSpan={metrics.length + 2}>
                      Chưa có dữ liệu trong khoảng đã chọn.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <h2 className="font-medium">So sánh với kỳ trước · {metrics[0] ?? '—'}</h2>
          <div className="mt-3 overflow-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  {(
                    [
                      ['name', 'Page'],
                      ['current', 'Kỳ này'],
                      ['previous', 'Kỳ trước'],
                      ['changePercent', 'Thay đổi'],
                    ] as const
                  ).map(([key, label]) => (
                    <th className="p-2" key={key}>
                      <button className="underline" type="button" onClick={() => toggleCompareSort(key)}>
                        {label}
                        {compareSort.key === key ? (compareSort.direction === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedComparison.map((row) => (
                  <tr className="border-b" key={row.pageId}>
                    <td className="p-2">{row.name}</td>
                    <td className="p-2">{formatMetric(row.current)}</td>
                    <td className="p-2">{formatMetric(row.previous)}</td>
                    <td className="p-2">
                      {row.changePercent === null ? '—' : `${row.changePercent.toFixed(1)}%`}
                    </td>
                  </tr>
                ))}
                {comparison.length === 0 && (
                  <tr>
                    <td className="p-3 text-slate-500" colSpan={4}>
                      Chưa có dữ liệu so sánh.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-medium">Lịch sử sync và lỗi</h2>
              <p className="mt-1 text-xs text-slate-500">Theo dõi run gần đây của từng Page.</p>
            </div>
            <select
              className="rounded border p-2 text-sm"
              value={syncPageId}
              onChange={(event) => setSyncPageId(event.target.value)}
            >
              <option value="">Chọn Page</option>
              {pages.map((page) => (
                <option key={page.id} value={page.id}>
                  {page.name}
                </option>
              ))}
            </select>
          </div>
          <div className="mt-3 overflow-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-2">Bắt đầu</th>
                  <th className="p-2">Range</th>
                  <th className="p-2">Status</th>
                  <th className="p-2">Lỗi</th>
                  <th className="p-2">Kết thúc</th>
                </tr>
              </thead>
              <tbody>
                {syncRuns.map((run) => (
                  <tr className="border-b" key={run.id}>
                    <td className="p-2 whitespace-nowrap">{formatDateTime(run.startedAt)}</td>
                    <td className="p-2 whitespace-nowrap">
                      {run.rangeStart} → {run.rangeEnd}
                    </td>
                    <td className="p-2">{run.status}</td>
                    <td className="p-2 max-w-md break-words text-red-700">{run.error ?? '—'}</td>
                    <td className="p-2 whitespace-nowrap">
                      {run.finishedAt ? formatDateTime(run.finishedAt) : '—'}
                    </td>
                  </tr>
                ))}
                {syncRuns.length === 0 && (
                  <tr>
                    <td className="p-3 text-slate-500" colSpan={5}>
                      Chưa có sync run cho Page này.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}

function TrendChart({ lines }: { lines: TrendLine[] }) {
  const width = 900;
  const height = 280;
  const left = 58;
  const right = 18;
  const top = 20;
  const bottom = 42;
  const dates = [...new Set(lines.flatMap((line) => line.points.map((point) => point.date)))].sort();
  const values = lines.flatMap((line) => line.points.map((point) => point.value));
  if (dates.length === 0 || values.length === 0) {
    return (
      <div className="flex h-64 min-w-[700px] items-center justify-center rounded border text-sm text-slate-500">
        Chưa có dữ liệu để vẽ.
      </div>
    );
  }
  const minValue = Math.min(0, ...values);
  const maxValue = Math.max(...values);
  const span = maxValue - minValue || 1;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const x = (date: string) =>
    left + (dates.length === 1 ? plotWidth / 2 : (dates.indexOf(date) / (dates.length - 1)) * plotWidth);
  const y = (value: number) => top + (1 - (value - minValue) / span) * plotHeight;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({ ratio, value: maxValue - ratio * span }));
  return (
    <div className="min-w-[900px]">
      <svg
        className="h-auto w-full"
        role="img"
        viewBox={`0 0 ${width} ${height}`}
        aria-label="Biểu đồ xu hướng insights"
      >
        {ticks.map((tick) => {
          const yy = top + tick.ratio * plotHeight;
          return (
            <g key={tick.ratio}>
              <line x1={left} x2={width - right} y1={yy} y2={yy} stroke="#e2e8f0" strokeWidth="1" />
              <text x={left - 8} y={yy + 4} textAnchor="end" fontSize="11" fill="#64748b">
                {compactNumber(tick.value)}
              </text>
            </g>
          );
        })}
        {lines.map((line) => (
          <polyline
            key={line.key}
            fill="none"
            stroke={line.color}
            strokeWidth="2"
            points={line.points.map((point) => `${x(point.date)},${y(point.value)}`).join(' ')}
          />
        ))}
        <text x={left} y={height - 10} fontSize="11" fill="#64748b">
          {dates[0]}
        </text>
        <text x={width - right} y={height - 10} textAnchor="end" fontSize="11" fill="#64748b">
          {dates.at(-1)}
        </text>
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {lines.map((line) => (
          <span className="flex items-center gap-1" key={line.key}>
            <span className="inline-block h-0.5 w-4" style={{ backgroundColor: line.color }} />
            {line.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function makeTrendLines(pages: InsightPageView[], metrics: InsightMetric[]): TrendLine[] {
  const lines: TrendLine[] = [];
  for (const page of pages) {
    for (const metric of metrics) {
      const points = page.series[metric] ?? [];
      if (!points.length) continue;
      const index = lines.length;
      lines.push({
        key: `${page.pageId}:${metric}`,
        label: `${page.name} · ${metric}`,
        points: [...points].sort((a, b) => a.date.localeCompare(b.date)),
        color: CHART_COLORS[index % CHART_COLORS.length]!,
      });
    }
  }
  return lines;
}

function normalizePickerPages(raw: unknown): PickerPage[] {
  const rows = extractArray(raw, ['data', 'pages']);
  return rows.flatMap((row) => {
    const item = asRecord(row);
    const id = asString(item.id) ?? asString(item.pageId) ?? asString(item.page_id);
    if (!id) return [];
    return [
      {
        id,
        name: asString(item.name) ?? id,
        status: asString(item.status) ?? 'unknown',
        brandId: asString(item.brandId) ?? asString(item.brand_id),
        groupIds: Array.isArray(item.groups)
          ? item.groups.flatMap((group) => {
              const groupId = asString(asRecord(group).id);
              return groupId ? [groupId] : [];
            })
          : [],
      },
    ];
  });
}

function normalizeNamedRows(raw: unknown): Array<{ id: string; name: string }> {
  const rows = Array.isArray(raw) ? raw : extractArray(raw, ['data', 'rows']);
  return rows.flatMap((row) => {
    const item = asRecord(row);
    const id = asString(item.id);
    if (!id) return [];
    return [{ id, name: asString(item.name) ?? id }];
  });
}

function normalizeInsightPages(raw: unknown): InsightPageView[] {
  const root = asRecord(raw);
  const data = asRecord(root.data);
  const rows = Array.isArray(root.pages)
    ? root.pages
    : Array.isArray(data.pages)
      ? data.pages
      : Array.isArray(root.data)
        ? root.data
        : [];
  return rows.flatMap((row) => {
    const item = asRecord(row);
    const pageId = asString(item.pageId) ?? asString(item.page_id) ?? asString(item.id);
    if (!pageId) return [];
    const rawSeries = asRecord(item.series);
    const series: Partial<Record<InsightMetric, InsightPoint[]>> = {};
    for (const { value: metric } of METRICS) {
      const points = Array.isArray(rawSeries[metric]) ? (rawSeries[metric] as unknown[]) : [];
      series[metric] = points.flatMap((point) => {
        const value = asRecord(point);
        const date = asString(value.date) ?? asString(value.metric_date);
        const numeric = asNumber(value.value);
        return date && numeric !== null ? [{ date, value: numeric }] : [];
      });
    }
    const rawTotals = asRecord(item.totals);
    const totals: Partial<Record<InsightMetric, number>> = {};
    for (const { value: metric } of METRICS) {
      const total = asNumber(rawTotals[metric]);
      if (total !== null) totals[metric] = total;
    }
    return [
      {
        pageId,
        name: asString(item.name) ?? asString(item.pageName) ?? asString(item.page_name) ?? pageId,
        followers: asNumber(item.followers),
        series,
        totals,
      },
    ];
  });
}

function normalizeCompareRows(raw: unknown): CompareRow[] {
  const rows = extractArray(raw, ['data', 'rows', 'pages', 'comparison']);
  return rows.flatMap((row) => {
    const item = asRecord(row);
    const pageId = asString(item.pageId) ?? asString(item.page_id) ?? asString(item.id);
    if (!pageId) return [];
    return [
      {
        pageId,
        name: asString(item.name) ?? asString(item.pageName) ?? asString(item.page_name) ?? pageId,
        current: firstNumber(item, ['current', 'currentValue', 'current_value', 'value']),
        previous: firstNumber(item, ['previous', 'previousValue', 'previous_value']),
        changePercent: firstNumber(item, [
          'changePercent',
          'change_percent',
          'pctChange',
          'pct_change',
          'percentChange',
        ]),
      },
    ];
  });
}

function normalizeSyncRuns(raw: unknown): SyncRunView[] {
  const rows = extractArray(raw, ['data', 'runs', 'syncRuns', 'sync_runs']);
  return rows.flatMap((row) => {
    const item = asRecord(row);
    const id = asString(item.id);
    if (!id) return [];
    return [
      {
        id,
        pageId: asString(item.pageId) ?? asString(item.facebookPageId) ?? asString(item.page_id) ?? '',
        rangeStart: asString(item.rangeStart) ?? asString(item.range_start) ?? '—',
        rangeEnd: asString(item.rangeEnd) ?? asString(item.range_end) ?? '—',
        status: asString(item.status) ?? 'unknown',
        error: asString(item.error),
        startedAt: asString(item.startedAt) ?? asString(item.started_at) ?? '',
        finishedAt: asString(item.finishedAt) ?? asString(item.finished_at),
      },
    ];
  });
}

function extractArray(raw: unknown, keys: string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  const root = asRecord(raw);
  for (const key of keys) {
    if (Array.isArray(root[key])) return root[key] as unknown[];
  }
  const data = asRecord(root.data);
  for (const key of keys) {
    if (Array.isArray(data[key])) return data[key] as unknown[];
  }
  return [];
}

function extractStringArray(raw: unknown, keys: string[]): string[] {
  const root = asRecord(raw);
  const data = asRecord(root.data);
  for (const key of keys) {
    const value = root[key] ?? data[key];
    if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  }
  return [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

function firstNumber(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = asNumber(record[key]);
    if (value !== null) return value;
  }
  return null;
}

function apiError(raw: unknown, fallback: string): string {
  const root = asRecord(raw);
  const error = asRecord(root.error);
  const code = asString(error.code);
  const message = asString(error.message) ?? fallback;
  return code ? `${code}: ${message}` : message;
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function filenameFromDisposition(value: string | null): string | null {
  if (!value) return null;
  const encoded = value.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.replaceAll('"', ''));
    } catch {
      return encoded;
    }
  }
  return value.match(/filename="?([^";]+)"?/i)?.[1] ?? null;
}

function formatMetric(value: number | null): string {
  return value === null ? '—' : new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(value);
}

function compactNumber(value: number): string {
  return new Intl.NumberFormat('vi-VN', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

export function sortComparisonRows(
  rows: CompareRow[],
  key: CompareSortKey,
  direction: 'asc' | 'desc',
): CompareRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === 'name') return a.name.localeCompare(b.name, 'vi') * factor;
    const left = a[key];
    const right = b[key];
    if (left === null && right === null) return a.name.localeCompare(b.name, 'vi');
    if (left === null) return 1;
    if (right === null) return -1;
    return (left - right) * factor || a.name.localeCompare(b.name, 'vi');
  });
}

function dateInputDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function inclusiveDayCount(from: string, to: string): number {
  const start = Date.parse(from + 'T00:00:00.000Z');
  const end = Date.parse(to + 'T00:00:00.000Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return 0;
  return Math.floor((end - start) / 86_400_000) + 1;
}

function readCookie(name: string): string | null {
  for (const part of document.cookie.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return null;
}
