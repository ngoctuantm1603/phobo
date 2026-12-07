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
  previous: {
    totals: Partial<Record<InsightMetric, number>>;
    series: Partial<Record<InsightMetric, InsightPoint[]>>;
  } | null;
  deltaPct: Partial<Record<InsightMetric, number | null>>;
  sharpDrop: boolean;
}

interface SummaryRow {
  id: string;
  name: string;
  pageCount: number;
  total: number | null;
  followers: number | null;
  deltaPct: number | null;
  topUp: Array<{ name: string; deltaPct: number | null }>;
  topDown: Array<{ name: string; deltaPct: number | null }>;
}

type SummarySort = 'name' | 'pageCount' | 'total' | 'followers' | 'deltaPct';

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
  previous?: boolean;
}

export interface CrossPromoInsightRow {
  campaignId: string;
  name: string;
  targetPageName: string | null;
  publishedCount: number;
  t0Followers: number | null;
  t7Delta: number | null;
  t7DeltaPct: number | null;
  t14Delta: number | null;
  t14DeltaPct: number | null;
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
  const [comparePrevious, setComparePrevious] = useState(false);
  const [summaryTab, setSummaryTab] = useState<'brand' | 'group'>('brand');
  const [summaryRows, setSummaryRows] = useState<SummaryRow[]>([]);
  const [summarySort, setSummarySort] = useState<{ key: SummarySort; direction: 'asc' | 'desc' }>({
    key: 'total',
    direction: 'desc',
  });
  const [syncRuns, setSyncRuns] = useState<SyncRunView[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);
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
  const [dashboardTab, setDashboardTab] = useState<'overview' | 'cross_promo'>('overview');
  const [crossPromoRows, setCrossPromoRows] = useState<CrossPromoInsightRow[]>([]);
  const [crossPromoBusy, setCrossPromoBusy] = useState(false);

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

  const trendLines = useMemo(
    () => makeTrendLines(insightPages, metrics, comparePrevious),
    [insightPages, metrics, comparePrevious],
  );
  const sortedSummary = useMemo(
    () => sortSummaryRows(summaryRows, summarySort.key, summarySort.direction),
    [summaryRows, summarySort],
  );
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

  async function loadCrossPromoCampaigns() {
    setCrossPromoBusy(true);
    try {
      const response = await apiFetch('/api/v1/campaigns?limit=200', { credentials: 'include' });
      const body = await safeJson(response);
      if (!response.ok) {
        setError(apiError(body, 'Không tải được chiến dịch đẩy chéo.'));
        setCrossPromoRows([]);
        return;
      }
      const campaigns = extractArray(body, ['data']).flatMap((rawCampaign) => {
        const campaign = asRecord(rawCampaign);
        const id = asString(campaign.id);
        if (!id || asString(campaign.kind) !== 'cross_promo') return [];
        return [{ id, name: asString(campaign.name) ?? id }];
      });
      const rows = await Promise.all(
        campaigns.map(async (campaign) => {
          const growthResponse = await apiFetch(
            `/api/v1/campaigns/${encodeURIComponent(campaign.id)}/growth`,
            { credentials: 'include' },
          );
          const growthBody = await safeJson(growthResponse);
          return normalizeCrossPromoGrowthRow(campaign, growthResponse.ok ? growthBody : null);
        }),
      );
      setCrossPromoRows(rows);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tải được chiến dịch đẩy chéo.');
      setCrossPromoRows([]);
    } finally {
      setCrossPromoBusy(false);
    }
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
      if (comparePrevious) pageQuery.set('compare', 'previous_period');
      const summaryQuery = new URLSearchParams({
        by: summaryTab,
        from,
        to,
        metric: metrics[0] ?? 'followers_count',
        compare: 'previous_period',
      });
      const [pagesResponse, compareResponse, summaryResponse] = await Promise.all([
        apiFetch('/api/v1/insights/pages?' + pageQuery.toString(), { credentials: 'include' }),
        apiFetch('/api/v1/insights/compare?' + compareQuery.toString(), { credentials: 'include' }),
        apiFetch('/api/v1/insights/summary?' + summaryQuery.toString(), { credentials: 'include' }),
      ]);
      const pagesBody = await safeJson(pagesResponse);
      const compareBody = await safeJson(compareResponse);
      const summaryBody = await safeJson(summaryResponse);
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
      if (summaryResponse.ok) setSummaryRows(normalizeSummaryRows(summaryBody));
      else setSummaryRows([]);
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

  async function retrySyncPage(run: SyncRunView) {
    const csrf = readCookie('phobo_csrf');
    if (!csrf) {
      setSyncError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
      return;
    }
    setSyncError(null);
    try {
      const response = await apiFetch('/api/v1/insights/sync', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ page_ids: [run.pageId], since: run.rangeStart, until: run.rangeEnd }),
      });
      const body = await safeJson(response);
      if (!response.ok) {
        setSyncError(apiError(body, 'Không thể đồng bộ lại Page.'));
        return;
      }
      setNotice('Đã xếp hàng đồng bộ lại Page.');
      await loadSyncRuns(run.pageId);
    } catch (caught) {
      setSyncError(caught instanceof Error ? caught.message : 'Không thể đồng bộ lại Page.');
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
    setSyncError(null);
    try {
      const response = await apiFetch('/api/v1/insights/sync-runs?page_id=' + encodeURIComponent(pageId), {
        credentials: 'include',
      });
      const body = await safeJson(response);
      if (!response.ok) {
        setSyncError(apiError(body, 'Không tải được lịch sử sync.'));
        return;
      }
      setSyncRuns(normalizeSyncRuns(body));
    } catch (caught) {
      setSyncError(caught instanceof Error ? caught.message : 'Không tải được lịch sử sync.');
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

  function toggleSummarySort(key: SummarySort) {
    setSummarySort((current) => ({
      key,
      direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc',
    }));
  }

  async function loadSummary(by: 'brand' | 'group') {
    setSummaryTab(by);
    try {
      const query = new URLSearchParams({
        by,
        from,
        to,
        metric: metrics[0] ?? 'followers_count',
        compare: 'previous_period',
      });
      const response = await apiFetch('/api/v1/insights/summary?' + query.toString(), {
        credentials: 'include',
      });
      const body = await safeJson(response);
      if (!response.ok) throw new Error(apiError(body, 'Không tải được báo cáo tổng hợp.'));
      setSummaryRows(normalizeSummaryRows(body));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tải được báo cáo tổng hợp.');
    }
  }

  function exportSummaryCsv() {
    const values = [
      ['Tên', 'Số Page', 'Tổng metric', 'Followers', 'Δ %', 'Top tăng', 'Top giảm'],
      ...sortedSummary.map((row) => [
        row.name,
        String(row.pageCount),
        String(row.total ?? ''),
        String(row.followers ?? ''),
        String(row.deltaPct ?? ''),
        row.topUp.map((item) => item.name).join('; '),
        row.topDown.map((item) => item.name).join('; '),
      ]),
    ];
    const csv = '\uFEFF' + values.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
    const href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = `insights-${summaryTab}-${from}-${to}.csv`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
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

        <div className="mt-6 flex gap-2" role="tablist" aria-label="Insights">
          <button
            type="button"
            role="tab"
            aria-selected={dashboardTab === 'overview'}
            className={`rounded border px-4 py-2 text-sm ${dashboardTab === 'overview' ? 'bg-slate-900 text-white' : 'bg-white'}`}
            onClick={() => setDashboardTab('overview')}
          >
            Tổng quan
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={dashboardTab === 'cross_promo'}
            className={`rounded border px-4 py-2 text-sm ${dashboardTab === 'cross_promo' ? 'bg-slate-900 text-white' : 'bg-white'}`}
            onClick={() => {
              setDashboardTab('cross_promo');
              void loadCrossPromoCampaigns();
            }}
          >
            Đẩy chéo
          </button>
        </div>

        {dashboardTab === 'cross_promo' && (
          <section className="mt-4 rounded-xl border bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-medium">Hiệu quả chiến dịch đẩy chéo</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Followers của Page mục tiêu tại T0, T0+7 và T0+14.
                </p>
              </div>
              <button
                type="button"
                className="rounded border px-3 py-2 text-sm"
                disabled={crossPromoBusy}
                onClick={() => void loadCrossPromoCampaigns()}
              >
                {crossPromoBusy ? 'Đang tải...' : 'Tải lại'}
              </button>
            </div>
            <div className="mt-4 overflow-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="p-2">Chiến dịch</th>
                    <th className="p-2">Page mục tiêu</th>
                    <th className="p-2">T0</th>
                    <th className="p-2">T0+7</th>
                    <th className="p-2">T0+14</th>
                    <th className="p-2">Đã đăng</th>
                  </tr>
                </thead>
                <tbody>
                  {crossPromoRows.map((row) => (
                    <tr className="border-b" key={row.campaignId}>
                      <td className="p-2">
                        <a
                          className="font-medium underline"
                          href={`/campaigns/${encodeURIComponent(row.campaignId)}`}
                        >
                          {row.name}
                        </a>
                      </td>
                      <td className="p-2">{row.targetPageName ?? '—'}</td>
                      <td className="p-2">{formatMetric(row.t0Followers)}</td>
                      <td className="p-2">{formatCrossPromoDelta(row.t7Delta, row.t7DeltaPct)}</td>
                      <td className="p-2">{formatCrossPromoDelta(row.t14Delta, row.t14DeltaPct)}</td>
                      <td className="p-2">{row.publishedCount}</td>
                    </tr>
                  ))}
                  {!crossPromoRows.length && !crossPromoBusy && (
                    <tr>
                      <td className="p-3 text-slate-500" colSpan={6}>
                        Chưa có chiến dịch đẩy chéo.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <div className={dashboardTab === 'overview' ? '' : 'hidden'}>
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
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={comparePrevious}
                    onChange={(event) => setComparePrevious(event.target.checked)}
                  />
                  So sánh kỳ trước
                </label>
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
                        {page.sharpDrop && (
                          <span className="ml-2 rounded bg-red-100 px-2 py-0.5 text-xs text-red-700">
                            Giảm mạnh
                          </span>
                        )}
                        <div className="font-mono text-[11px] text-slate-400">{page.pageId}</div>
                      </td>
                      <td className="p-2">{formatMetric(page.followers)}</td>
                      {metrics.map((metric) => (
                        <td className="p-2" key={metric}>
                          {formatMetric(page.totals[metric] ?? null)}
                          {comparePrevious && (
                            <div className="text-xs text-slate-500">
                              Kỳ trước: {formatMetric(page.previous?.totals[metric] ?? null)}
                            </div>
                          )}
                          {comparePrevious && (
                            <div className={deltaColor(page.deltaPct[metric] ?? null)}>
                              Δ {formatDelta(page.deltaPct[metric] ?? null)}
                            </div>
                          )}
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
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex gap-2" role="tablist" aria-label="Báo cáo tổng hợp">
                <button
                  type="button"
                  role="tab"
                  aria-selected={summaryTab === 'brand'}
                  className={`rounded border px-3 py-2 text-sm ${summaryTab === 'brand' ? 'bg-slate-900 text-white' : ''}`}
                  onClick={() => void loadSummary('brand')}
                >
                  Theo brand
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={summaryTab === 'group'}
                  className={`rounded border px-3 py-2 text-sm ${summaryTab === 'group' ? 'bg-slate-900 text-white' : ''}`}
                  onClick={() => void loadSummary('group')}
                >
                  Theo nhóm
                </button>
              </div>
              <button type="button" className="rounded border px-3 py-2 text-sm" onClick={exportSummaryCsv}>
                Xuất CSV bảng tổng hợp
              </button>
            </div>
            <div className="mt-3 overflow-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    {(
                      [
                        ['name', 'Tên'],
                        ['pageCount', 'Số Page'],
                        ['total', 'Tổng metric'],
                        ['followers', 'Followers'],
                        ['deltaPct', 'Δ %'],
                      ] as const
                    ).map(([key, label]) => (
                      <th className="p-2" key={key}>
                        <button type="button" className="underline" onClick={() => toggleSummarySort(key)}>
                          {label}
                          {summarySort.key === key ? (summarySort.direction === 'asc' ? ' ↑' : ' ↓') : ''}
                        </button>
                      </th>
                    ))}
                    <th className="p-2">Top tăng</th>
                    <th className="p-2">Top giảm</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedSummary.map((row) => (
                    <tr className="border-b" key={row.id}>
                      <td className="p-2">{row.name}</td>
                      <td className="p-2">{row.pageCount}</td>
                      <td className="p-2">{formatMetric(row.total)}</td>
                      <td className="p-2">{formatMetric(row.followers)}</td>
                      <td className={`p-2 ${deltaColor(row.deltaPct)}`}>{formatDelta(row.deltaPct)}</td>
                      <td className="p-2">{row.topUp.map((item) => item.name).join(', ') || '—'}</td>
                      <td className="p-2">{row.topDown.map((item) => item.name).join(', ') || '—'}</td>
                    </tr>
                  ))}
                  {!sortedSummary.length && (
                    <tr>
                      <td colSpan={7} className="p-3 text-slate-500">
                        Chưa có dữ liệu tổng hợp.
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
                        <span className={deltaColor(row.changePercent)}>
                          {formatDelta(row.changePercent)}
                        </span>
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
              {syncPageId && (
                <button
                  type="button"
                  className="rounded border px-3 py-2 text-sm"
                  onClick={() => void loadSyncRuns(syncPageId)}
                >
                  Làm mới lịch sử
                </button>
              )}
            </div>
            {syncError && (
              <p role="alert" className="mt-2 text-sm text-red-700">
                {syncError}
              </p>
            )}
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
                      <td className="p-2">{syncStatusLabel(run.status)}</td>
                      <td
                        className={`p-2 max-w-md break-words ${syncRunMessageClass(run.status, run.error)}`}
                      >
                        {localizeSyncError(run.error)}
                        {run.status === 'failed' && (
                          <button
                            className="ml-2 underline"
                            type="button"
                            onClick={() => void retrySyncPage(run)}
                          >
                            Đồng bộ lại
                          </button>
                        )}
                      </td>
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
            strokeDasharray={line.previous ? '6 5' : undefined}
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

function makeTrendLines(
  pages: InsightPageView[],
  metrics: InsightMetric[],
  comparePrevious = false,
): TrendLine[] {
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
      if (comparePrevious && page.previous?.series[metric]?.length) {
        const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
        const previous = page.previous.series[metric]!;
        lines.push({
          key: `${page.pageId}:${metric}:previous`,
          label: `${page.name} · ${metric} (kỳ trước)`,
          points: [...previous]
            .sort((a, b) => a.date.localeCompare(b.date))
            .map((point, offset) => ({ date: sorted[offset]?.date ?? point.date, value: point.value })),
          color: CHART_COLORS[index % CHART_COLORS.length]!,
          previous: true,
        });
      }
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
    const series = normalizeMetricSeries(item.series);
    const totals = normalizeMetricTotals(item.totals);
    const previous = item.previous && typeof item.previous === 'object' ? asRecord(item.previous) : null;
    const delta = asRecord(item.delta_pct);
    const anomaly = asRecord(item.anomaly);
    return [
      {
        pageId,
        name: asString(item.name) ?? asString(item.pageName) ?? asString(item.page_name) ?? pageId,
        followers: asNumber(item.followers),
        series,
        totals,
        previous: previous
          ? { totals: normalizeMetricTotals(previous.totals), series: normalizeMetricSeries(previous.series) }
          : null,
        deltaPct: Object.fromEntries(METRICS.map(({ value }) => [value, asNumber(delta[value])])) as Partial<
          Record<InsightMetric, number | null>
        >,
        sharpDrop:
          item.needs_attention === true || anomaly.drop === true || anomaly.followers_decrease === true,
      },
    ];
  });
}

export function normalizeCrossPromoGrowthRow(
  campaign: { id: string; name: string },
  raw: unknown,
): CrossPromoInsightRow {
  const root = asRecord(raw);
  const data = asRecord(root.data ?? raw);
  const t0 = asRecord(data.t0);
  const t7 = asRecord(data.t7);
  const t14 = asRecord(data.t14);
  return {
    campaignId: campaign.id,
    name: campaign.name,
    targetPageName: asString(data.target_page_name) ?? asString(data.targetPageName),
    publishedCount: asNumber(data.published_count) ?? asNumber(data.publishedCount) ?? 0,
    t0Followers: asNumber(t0.followers),
    t7Delta: asNumber(t7.delta),
    t7DeltaPct: asNumber(t7.delta_pct) ?? asNumber(t7.deltaPct),
    t14Delta: asNumber(t14.delta),
    t14DeltaPct: asNumber(t14.delta_pct) ?? asNumber(t14.deltaPct),
  };
}

export function formatCrossPromoDelta(delta: number | null, deltaPct: number | null): string {
  if (delta === null && deltaPct === null) return '—';
  const absolute = delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta}`;
  const percent = deltaPct === null ? '—' : `${deltaPct > 0 ? '+' : ''}${deltaPct.toFixed(1)}%`;
  return `${absolute} (${percent})`;
}

function normalizeMetricTotals(raw: unknown): Partial<Record<InsightMetric, number>> {
  const source = asRecord(raw);
  const totals: Partial<Record<InsightMetric, number>> = {};
  for (const { value } of METRICS) {
    const numeric = asNumber(source[value]);
    if (numeric !== null) totals[value] = numeric;
  }
  return totals;
}

function normalizeMetricSeries(raw: unknown): Partial<Record<InsightMetric, InsightPoint[]>> {
  const source = asRecord(raw);
  const series: Partial<Record<InsightMetric, InsightPoint[]>> = {};
  for (const { value } of METRICS) {
    series[value] = (Array.isArray(source[value]) ? (source[value] as unknown[]) : []).flatMap((rawPoint) => {
      const point = asRecord(rawPoint);
      const date = asString(point.date) ?? asString(point.metric_date);
      const numeric = asNumber(point.value);
      return date && numeric !== null ? [{ date, value: numeric }] : [];
    });
  }
  return series;
}

export function normalizeSummaryRows(raw: unknown): SummaryRow[] {
  return extractArray(raw, ['data', 'rows']).flatMap((value) => {
    const row = asRecord(value);
    const id = asString(row.id);
    if (!id) return [];
    const top = (key: string) =>
      (Array.isArray(row[key]) ? (row[key] as unknown[]) : [])
        .map((item) => asRecord(item))
        .map((item) => ({
          name: asString(item.name) ?? asString(item.page_id) ?? 'Page',
          deltaPct: asNumber(item.delta_pct),
        }));
    return [
      {
        id,
        name: asString(row.name) ?? id,
        pageCount: asNumber(row.page_count) ?? 0,
        total: asNumber(row.total),
        followers: asNumber(row.followers),
        deltaPct: asNumber(row.delta_pct),
        topUp: top('top_up'),
        topDown: top('top_down'),
      },
    ];
  });
}

export function sortSummaryRows(
  rows: SummaryRow[],
  key: SummarySort,
  direction: 'asc' | 'desc',
): SummaryRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === 'name') return a.name.localeCompare(b.name, 'vi') * factor;
    const left = a[key];
    const right = b[key];
    if (left === null) return right === null ? a.name.localeCompare(b.name, 'vi') : 1;
    if (right === null) return -1;
    return (left - right) * factor || a.name.localeCompare(b.name, 'vi');
  });
}

export function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@]/u.test(value.trimStart()) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function formatDelta(value: number | null): string {
  if (value === null) return '—';
  return `${value > 0 ? '↑ +' : value < 0 ? '↓ ' : ''}${value.toFixed(1)}%`;
}

function deltaColor(value: number | null): string {
  return value === null
    ? 'text-slate-500'
    : value < 0
      ? 'text-red-700'
      : value > 0
        ? 'text-green-700'
        : 'text-slate-600';
}

export function localizeSyncError(value: string | null): string {
  if (!value) return '—';
  const code = value.toUpperCase();
  if (code === 'PARTIAL_METRICS') return 'Meta từ chối một số chỉ số; các chỉ số còn lại đã lưu.';
  if (code.includes('TOKEN') || code.includes('OAUTH') || code.includes('190'))
    return 'Token Meta đã hết hạn hoặc bị thu hồi. Hãy kết nối lại Page.';
  if (code.includes('PERMISSION') || code.includes('200'))
    return 'Meta từ chối quyền truy cập Insights của Page.';
  if (code.includes('RATE') || code.includes('429') || code.includes('LIMIT'))
    return 'Meta giới hạn tần suất yêu cầu. Vui lòng thử lại sau.';
  if (code.includes('TIMEOUT') || code.includes('NETWORK'))
    return 'Mất kết nối hoặc quá thời gian chờ Meta. Vui lòng thử lại.';
  return value;
}

export function syncRunMessageClass(status: string, error: string | null): string {
  return status === 'failed' ? 'text-red-700' : error ? 'text-amber-700' : 'text-slate-500';
}

function syncStatusLabel(value: string): string {
  return (
    (
      {
        pending: 'Đang chờ',
        running: 'Đang đồng bộ',
        completed: 'Thành công',
        ok: 'Thành công',
        success: 'Thành công',
        failed: 'Thất bại',
      } as Record<string, string>
    )[value] ?? value
  );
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
