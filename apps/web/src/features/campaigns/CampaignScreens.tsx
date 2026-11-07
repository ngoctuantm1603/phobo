import { apiFetch } from '../../lib/api';
import { useEffect, useState, type DragEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ContentTypeName, ContentListRow } from '../content/ContentScreens';
import { toLocalDatetime } from '../publications/PublicationsScreen';
import { requireCsrf } from '../meta/MetaConnectionsScreen';
import type { PageRow, PageGroupRow, PageTagRow } from '../pages/PagesScreen';
import { ConfirmDialog } from '../../components/ui';
import { browserTimezone, formatDateTime } from '../../lib/format';

export type CampaignStatus = 'draft' | 'active' | 'paused' | 'completed' | 'cancelled';

export type CampaignKind = 'standard' | 'cross_promo';

export type CampaignWizardStep = 1 | 2 | 3 | 4 | 5;

export type CampaignScheduleMode = 'fixed_slots' | 'interval';

export type CampaignDistribution = 'round_robin' | 'all_contents_each_page';

export interface CampaignSettingsView {
  timezone: string;
  schedule: {
    mode: CampaignScheduleMode;
    slots?: string[];
    intervalMinutes?: number;
    daysOfWeek?: number[];
    startAt: string;
    endAt?: string;
  };
  distribution: CampaignDistribution;
  jitterMinutes: number;
  maxPerPagePerDay?: number;
}

export interface CampaignRow {
  id: string;
  name: string;
  status: CampaignStatus;
  kind?: CampaignKind;
  targetPageId?: string | null;
  target_page_id?: string | null;
  brandId: string | null;
  startsAt: string;
  endsAt: string | null;
  settings: CampaignSettingsView;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignDetailRow extends CampaignRow {
  targets: Array<{
    facebookPageId: string;
    facebookPage: { id: string; name: string; status: string };
  }>;
  contents: Array<{
    contentItemId: string;
    sortOrder: number;
    contentItem: { id: string; title: string; status: string; contentType?: ContentTypeName };
  }>;
  generations: Array<{
    id: string;
    planHash: string;
    publicationCount: number;
    createdAt: string;
  }>;
}

export interface CampaignWarning {
  code: string;
  pageId?: string;
  contentId?: string;
  scheduledAt?: string;
  message: string;
}

export interface CampaignPreviewRow {
  pageId: string;
  contentItemId: string;
  scheduledAtUtc: string;
  versionId: string;
  approvalId: string;
  pageName: string;
  contentTitle: string;
  renderedBody?: string | null;
  rendered_body?: string | null;
  renderedLink?: string | null;
  rendered_link?: string | null;
  message?: string | null;
  link?: string | null;
  payload?: { message?: string | null; link?: string | null } | null;
}

export interface CampaignPreviewResult {
  plan: CampaignPreviewRow[];
  warnings: CampaignWarning[];
  excluded: CampaignWarning[];
  plan_hash: string;
  counts: { pages: number; contents: number; planned: number; excluded: number; warnings: number };
}

export interface CampaignProgressView {
  campaignId: string;
  status: CampaignStatus;
  counts: Record<string, number>;
  total: number;
  nextScheduledAt: string | null;
  lastPublishedAt: string | null;
}

export interface CampaignGrowthPoint {
  date: string | null;
  followers: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface CampaignGrowthView {
  campaignId: string;
  targetPageId: string | null;
  targetPageName: string | null;
  publishedCount: number;
  baseline: CampaignGrowthPoint;
  t0: CampaignGrowthPoint;
  t7: CampaignGrowthPoint;
  t14: CampaignGrowthPoint;
  baselineComparison: { delta: number | null; deltaPct: number | null };
}

export interface CampaignSourceSuggestion {
  pageId: string;
  name: string;
  followers: number | null;
  brandId: string | null;
  sameBrand: boolean;
  sharedGroupIds: string[];
}

export function CampaignListScreen({ creationOnly = false }: { creationOnly?: boolean } = {}) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<CampaignRow[]>([]);
  const [brands, setBrands] = useState<Array<{ id: string; name: string }>>([]);
  const [name, setName] = useState('');
  const [brandId, setBrandId] = useState('');
  const [kind, setKind] = useState<CampaignKind>('standard');
  const [timezone, setTimezone] = useState(() => browserTimezone());
  const [usesBrowserTimezone, setUsesBrowserTimezone] = useState(true);
  const [mode, setMode] = useState<CampaignScheduleMode>('fixed_slots');
  const [slots, setSlots] = useState('09:00,14:00');
  const [intervalMinutes, setIntervalMinutes] = useState('120');
  const [startAt, setStartAt] = useState(() => campaignDefaultLocalStart());
  const [endAt, setEndAt] = useState(() => campaignDefaultLocalEnd());
  const [distribution, setDistribution] = useState<CampaignDistribution>('round_robin');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (creationOnly) void loadCreationLookups();
    else void loadCampaigns();
  }, [creationOnly]);

  async function loadCreationLookups() {
    const [brandsResponse, organizationResponse] = await Promise.all([
      apiFetch('/api/v1/org/brands', { credentials: 'include' }),
      apiFetch('/api/v1/org', { credentials: 'include' }),
    ]);
    if (brandsResponse.ok) {
      const body = (await brandsResponse.json()) as { data?: Array<{ id: string; name: string }> };
      setBrands(body.data ?? []);
    }
    if (organizationResponse.ok) {
      const organization = (await organizationResponse.json()) as { timezone?: string };
      if (organization.timezone) {
        setTimezone(organization.timezone);
        setUsesBrowserTimezone(false);
      }
    }
  }

  async function loadCampaigns() {
    setError(null);
    const response = await apiFetch('/api/v1/campaigns?limit=200', { credentials: 'include' });
    const body = (await response.json()) as {
      data?: CampaignRow[];
      error?: { message?: string };
    };
    if (!response.ok) {
      setError(body.error?.message ?? 'Không tải được danh sách campaign.');
      return;
    }
    setRows(body.data ?? []);
  }

  async function createCampaign(event: FormEvent) {
    event.preventDefault();
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    const startIso = campaignIso(startAt);
    const endIso = campaignIso(endAt);
    if (!startIso || !endIso) {
      setError('Cần nhập thời gian bắt đầu và kết thúc hợp lệ.');
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const settings = campaignSettingsFromForm({
        timezone,
        mode,
        slots,
        intervalMinutes,
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        startIso,
        endIso,
        distribution,
        jitterMinutes: 0,
        maxPerPagePerDay: undefined,
      });
      const response = await apiFetch('/api/v1/campaigns', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({
          name: name.trim(),
          kind,
          ...(brandId ? { brand_id: brandId } : {}),
          starts_at: startIso,
          ends_at: endIso,
          settings,
        }),
      });
      const body = (await response.json()) as {
        data?: CampaignRow;
        error?: { message?: string; details?: unknown };
      };
      if (!response.ok || !body.data) {
        setError(body.error?.message ?? 'Không tạo được campaign.');
        return;
      }
      setMessage('Đã tạo campaign draft.');
      await loadCampaigns();
      navigate(
        '/campaigns/' + encodeURIComponent(body.data.id) + (kind === 'cross_promo' ? '?step=1' : '?step=2'),
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tạo được campaign.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">{creationOnly ? 'Tạo chiến dịch' : 'Campaigns'}</h1>
            <p className="mt-1 text-sm text-slate-600">
              Tạo chiến dịch, chọn Page/nội dung và sinh lịch đăng.
            </p>
          </div>
          <div className="flex gap-4 text-sm">
            {!creationOnly && (
              <a className="underline" href="/campaigns/new">
                Tạo chiến dịch
              </a>
            )}
            <a className="underline" href="/publications">
              Lịch đăng
            </a>
            <a className="underline" href="/">
              Trang chính
            </a>
          </div>
        </header>

        {error && (
          <p className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}
        {message && <p className="mt-4 rounded border border-green-200 bg-green-50 p-3 text-sm">{message}</p>}

        {creationOnly && (
          <section className="mt-6 rounded-xl border bg-white p-5">
            <h2 className="font-medium">Tạo campaign</h2>
            <form className="mt-4 space-y-4" onSubmit={createCampaign}>
              <div className="grid gap-3 md:grid-cols-4">
                <label className="text-sm md:col-span-2">
                  Tên campaign
                  <input
                    className="mt-1 w-full rounded border p-2"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Black Friday 2026"
                    required
                  />
                </label>
                <label className="text-sm">
                  Brand
                  <select
                    className="mt-1 w-full rounded border p-2"
                    value={brandId}
                    onChange={(event) => setBrandId(event.target.value)}
                  >
                    <option value="">Không chọn</option>
                    {brands.map((brand) => (
                      <option key={brand.id} value={brand.id}>
                        {brand.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  Loại chiến dịch
                  <select
                    aria-label="Loại chiến dịch"
                    className="mt-1 w-full rounded border p-2"
                    value={kind}
                    onChange={(event) => setKind(event.target.value as CampaignKind)}
                  >
                    <option value="standard">Đăng thường</option>
                    <option value="cross_promo">Đẩy chéo Page</option>
                  </select>
                </label>
                <label className="text-sm">
                  Timezone
                  <input
                    aria-label="Timezone"
                    className="mt-1 w-full rounded border p-2"
                    value={timezone}
                    onChange={(event) => {
                      setTimezone(event.target.value);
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
              </div>
              <div className="grid gap-3 md:grid-cols-4">
                <label className="text-sm">
                  Bắt đầu
                  <input
                    className="mt-1 w-full rounded border p-2"
                    type="datetime-local"
                    value={startAt}
                    onChange={(event) => setStartAt(event.target.value)}
                    required
                  />
                </label>
                <label className="text-sm">
                  Kết thúc
                  <input
                    className="mt-1 w-full rounded border p-2"
                    type="datetime-local"
                    value={endAt}
                    onChange={(event) => setEndAt(event.target.value)}
                    required
                  />
                </label>
                <label className="text-sm">
                  Kiểu lịch
                  <select
                    className="mt-1 w-full rounded border p-2"
                    value={mode}
                    onChange={(event) => setMode(event.target.value as CampaignScheduleMode)}
                  >
                    <option value="fixed_slots">fixed_slots</option>
                    <option value="interval">interval</option>
                  </select>
                </label>
                <label className="text-sm">
                  Phân phối
                  <select
                    className="mt-1 w-full rounded border p-2"
                    value={distribution}
                    onChange={(event) => setDistribution(event.target.value as CampaignDistribution)}
                  >
                    <option value="round_robin">round_robin</option>
                    <option value="all_contents_each_page">all_contents_each_page</option>
                  </select>
                </label>
              </div>
              {mode === 'fixed_slots' ? (
                <label className="block text-sm">
                  Slots, phân cách bằng dấu phẩy
                  <input
                    className="mt-1 w-full rounded border p-2"
                    value={slots}
                    onChange={(event) => setSlots(event.target.value)}
                    placeholder="09:00,14:00"
                  />
                </label>
              ) : (
                <label className="block text-sm">
                  Khoảng cách (phút)
                  <input
                    className="mt-1 w-full rounded border p-2"
                    min={15}
                    type="number"
                    value={intervalMinutes}
                    onChange={(event) => setIntervalMinutes(event.target.value)}
                  />
                </label>
              )}
              <button
                className="rounded border px-4 py-2"
                disabled={busy || !name.trim() || !timezone}
                type="submit"
              >
                {busy ? 'Đang tạo...' : 'Tạo và mở wizard'}
              </button>
            </form>
          </section>
        )}

        {!creationOnly && (
          <section className="mt-6 overflow-auto rounded-xl border bg-white p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-medium">Danh sách campaign</h2>
              <button
                className="rounded border px-3 py-1 text-sm"
                type="button"
                onClick={() => void loadCampaigns()}
              >
                Tải lại
              </button>
            </div>
            <table className="mt-3 min-w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-3">Tên</th>
                  <th className="p-3">Trạng thái</th>
                  <th className="p-3">Bắt đầu</th>
                  <th className="p-3">Kết thúc</th>
                  <th className="p-3">Cập nhật</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr className="border-b" key={row.id}>
                    <td className="p-3">
                      <a className="font-medium underline" href={'/campaigns/' + encodeURIComponent(row.id)}>
                        {row.name}
                      </a>
                    </td>
                    <td className="p-3">{row.status}</td>
                    <td className="p-3 whitespace-nowrap">{formatDateTime(row.startsAt)}</td>
                    <td className="p-3 whitespace-nowrap">{formatDateTime(row.endsAt)}</td>
                    <td className="p-3 whitespace-nowrap">{formatDateTime(row.updatedAt)}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td className="p-4 text-slate-500" colSpan={5}>
                      Chưa có campaign.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </section>
        )}
      </div>
    </main>
  );
}

export function CampaignCreateScreen() {
  return <CampaignListScreen creationOnly />;
}

export function CampaignDetailScreen({ campaignId }: { campaignId: string }) {
  const [campaign, setCampaign] = useState<CampaignDetailRow | null>(null);
  const [pages, setPages] = useState<PageRow[]>([]);
  const [groups, setGroups] = useState<PageGroupRow[]>([]);
  const [tags, setTags] = useState<PageTagRow[]>([]);
  const [contents, setContents] = useState<ContentListRow[]>([]);
  const [pageIds, setPageIds] = useState<string[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [contentIds, setContentIds] = useState<string[]>([]);
  const [targetPageId, setTargetPageId] = useState('');
  const [sourceSuggestions, setSourceSuggestions] = useState<CampaignSourceSuggestion[]>([]);
  const [growth, setGrowth] = useState<CampaignGrowthView | null>(null);
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('');
  const [mode, setMode] = useState<CampaignScheduleMode>('fixed_slots');
  const [slots, setSlots] = useState('09:00,14:00');
  const [intervalMinutes, setIntervalMinutes] = useState('120');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [distribution, setDistribution] = useState<CampaignDistribution>('round_robin');
  const [jitterMinutes, setJitterMinutes] = useState('0');
  const [maxPerPagePerDay, setMaxPerPagePerDay] = useState('');
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);
  const [preview, setPreview] = useState<CampaignPreviewResult | null>(null);
  const [generationKey, setGenerationKey] = useState<string | null>(null);
  const [progress, setProgress] = useState<CampaignProgressView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wizardStep, setWizardStep] = useState<CampaignWizardStep>(() =>
    campaignWizardStepFromSearch(window.location.search),
  );
  const [draggedContentId, setDraggedContentId] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);

  useEffect(() => {
    void Promise.all([loadCampaign(), loadPickers(), loadProgress()]);
    const timer = window.setInterval(() => void loadProgress(true), 10_000);
    return () => window.clearInterval(timer);
  }, [campaignId]);

  function hydrateCampaign(row: CampaignDetailRow) {
    setCampaign(row);
    setName(row.name);
    const nextTargetPageId = campaignTargetPageId(row) ?? '';
    setTargetPageId(nextTargetPageId);
    setPageIds(
      row.targets
        .map((target) => target.facebookPageId)
        .filter((pageId) => !nextTargetPageId || pageId !== nextTargetPageId),
    );
    setContentIds(row.contents.map((item) => item.contentItemId));
    setGroupIds([]);
    setTagIds([]);
    const settings = row.settings;
    setTimezone((current) => settings.timezone || current);
    setMode(settings.schedule.mode);
    setSlots((settings.schedule.slots ?? ['09:00', '14:00']).join(','));
    setIntervalMinutes(String(settings.schedule.intervalMinutes ?? 120));
    setStartAt(toLocalDatetime(settings.schedule.startAt || row.startsAt));
    setEndAt(
      settings.schedule.endAt
        ? toLocalDatetime(settings.schedule.endAt)
        : row.endsAt
          ? toLocalDatetime(row.endsAt)
          : '',
    );
    setDistribution(settings.distribution);
    setJitterMinutes(String(settings.jitterMinutes ?? 0));
    setMaxPerPagePerDay(settings.maxPerPagePerDay ? String(settings.maxPerPagePerDay) : '');
    setDaysOfWeek(settings.schedule.daysOfWeek ?? [1, 2, 3, 4, 5, 6, 7]);
  }

  async function loadCampaign() {
    setError(null);
    const response = await apiFetch('/api/v1/campaigns/' + encodeURIComponent(campaignId), {
      credentials: 'include',
    });
    const body = (await response.json()) as { data?: CampaignDetailRow; error?: { message?: string } };
    if (!response.ok || !body.data) {
      setError(body.error?.message ?? 'Không tải được campaign.');
      return;
    }
    hydrateCampaign(body.data);
    const nextTargetPageId = campaignTargetPageId(body.data);
    if (campaignKind(body.data) === 'cross_promo') {
      if (nextTargetPageId) await Promise.all([loadGrowth(), loadSourceSuggestions(nextTargetPageId, false)]);
      else {
        setGrowth(null);
        setSourceSuggestions([]);
      }
    } else {
      setGrowth(null);
      setSourceSuggestions([]);
    }
  }

  async function loadPickers() {
    const [pagesResponse, groupsResponse, tagsResponse, contentResponse, organizationResponse] =
      await Promise.all([
        apiFetch('/api/v1/pages', { credentials: 'include' }),
        apiFetch('/api/v1/page-groups', { credentials: 'include' }),
        apiFetch('/api/v1/page-tags', { credentials: 'include' }),
        apiFetch('/api/v1/content?status=approved', { credentials: 'include' }),
        apiFetch('/api/v1/org', { credentials: 'include' }),
      ]);
    if (pagesResponse.ok) setPages(((await pagesResponse.json()) as { data?: PageRow[] }).data ?? []);
    if (groupsResponse.ok) setGroups(((await groupsResponse.json()) as { data?: PageGroupRow[] }).data ?? []);
    if (tagsResponse.ok) setTags(((await tagsResponse.json()) as { data?: PageTagRow[] }).data ?? []);
    if (contentResponse.ok)
      setContents(((await contentResponse.json()) as { data?: ContentListRow[] }).data ?? []);
    if (organizationResponse.ok) {
      const organization = (await organizationResponse.json()) as { timezone?: string };
      if (organization.timezone) setTimezone((current) => current || organization.timezone || '');
    }
  }

  async function loadSourceSuggestions(pageId: string, prefill: boolean) {
    const response = await apiFetch(
      '/api/v1/campaigns/source-suggestions?target_page_id=' + encodeURIComponent(pageId),
      { credentials: 'include' },
    );
    if (!response.ok) {
      setSourceSuggestions([]);
      return;
    }
    const suggestions = normalizeCampaignSourceSuggestions(await response.json());
    setSourceSuggestions(suggestions);
    if (prefill) {
      setPageIds((current) => [
        ...new Set([
          ...current.filter((currentPageId) => currentPageId !== pageId),
          ...suggestions.map((row) => row.pageId),
        ]),
      ]);
    }
  }

  async function loadGrowth() {
    const response = await apiFetch(`/api/v1/campaigns/${encodeURIComponent(campaignId)}/growth`, {
      credentials: 'include',
    });
    if (!response.ok) {
      setGrowth(null);
      return;
    }
    setGrowth(normalizeCampaignGrowth(await response.json()));
  }

  async function loadProgress(silent = false) {
    const response = await apiFetch(`/api/v1/campaigns/${encodeURIComponent(campaignId)}/progress`, {
      credentials: 'include',
    });
    if (!response.ok) {
      if (!silent) {
        const body = (await response.json()) as { error?: { message?: string } };
        setError(body.error?.message ?? 'Không tải được tiến độ campaign.');
      }
      return;
    }
    const body = (await response.json()) as { data: CampaignProgressView };
    setProgress(body.data);
    setCampaign((current) =>
      current && current.status !== body.data.status ? { ...current, status: body.data.status } : current,
    );
  }

  async function campaignMutation(
    url: string,
    init: RequestInit,
    successMessage: string,
  ): Promise<{ ok: boolean; body: unknown }> {
    const csrf = requireCsrf(setError);
    if (!csrf) return { ok: false, body: null };
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch(url, {
        ...init,
        credentials: 'include',
        headers: {
          'x-csrf-token': csrf,
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(init.headers ?? {}),
        },
      });
      const body = (await response.json()) as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      if (!response.ok) {
        setError(
          (body.error?.code ? body.error.code + ': ' : '') + (body.error?.message ?? 'Yêu cầu thất bại.'),
        );
        return { ok: false, body };
      }
      setMessage(successMessage);
      return { ok: true, body };
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Yêu cầu thất bại.');
      return { ok: false, body: null };
    } finally {
      setBusy(false);
    }
  }

  async function saveTargets() {
    const crossPromo = campaignKind(campaign) === 'cross_promo';
    if (crossPromo && !targetPageId) {
      setError('Cần chọn Page mục tiêu cho chiến dịch đẩy chéo.');
      return;
    }
    if (crossPromo) {
      const targetResult = await campaignMutation(
        `/api/v1/campaigns/${encodeURIComponent(campaignId)}`,
        { method: 'PATCH', body: JSON.stringify({ target_page_id: targetPageId }) },
        'Đã lưu Page mục tiêu.',
      );
      if (!targetResult.ok) return;
    }
    const result = await campaignMutation(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/targets`,
      {
        method: 'PUT',
        body: JSON.stringify({
          page_ids: pageIds.filter((pageId) => !targetPageId || pageId !== targetPageId),
          group_ids: crossPromo ? [] : groupIds,
          tag_ids: crossPromo ? [] : tagIds,
        }),
      },
      crossPromo ? 'Đã lưu Page mục tiêu và Page nguồn.' : 'Đã lưu Page targets.',
    );
    if (result.ok) {
      setPreview(null);
      setGenerationKey(null);
      await loadCampaign();
      setWizardStep(crossPromo ? 4 : 3);
    }
  }

  async function saveContents() {
    const result = await campaignMutation(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/contents`,
      { method: 'PUT', body: JSON.stringify({ content_item_ids: contentIds }) },
      'Đã lưu nội dung campaign.',
    );
    if (result.ok) {
      setPreview(null);
      setGenerationKey(null);
      await loadCampaign();
      setWizardStep(campaignKind(campaign) === 'cross_promo' ? 5 : 4);
    }
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    const startIso = campaignIso(startAt);
    const endIso = endAt ? campaignIso(endAt) : null;
    if (!startIso || (endAt && !endIso)) {
      setError('Thời gian campaign không hợp lệ.');
      return;
    }
    try {
      const settings = campaignSettingsFromForm({
        timezone,
        mode,
        slots,
        intervalMinutes,
        daysOfWeek,
        startIso,
        endIso: endIso ?? undefined,
        distribution,
        jitterMinutes: Number(jitterMinutes || '0'),
        maxPerPagePerDay: maxPerPagePerDay ? Number(maxPerPagePerDay) : undefined,
      });
      const result = await campaignMutation(
        `/api/v1/campaigns/${encodeURIComponent(campaignId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim(),
            starts_at: startIso,
            ends_at: endIso,
            settings,
          }),
        },
        'Đã lưu lịch campaign.',
      );
      if (result.ok) {
        setPreview(null);
        setGenerationKey(null);
        await loadCampaign();
        setWizardStep(campaignKind(campaign) === 'cross_promo' ? 3 : 2);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Cấu hình lịch không hợp lệ.');
    }
  }

  async function runPreview() {
    const result = await campaignMutation(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/preview`,
      { method: 'POST' },
      'Preview đã được tính lại; chưa ghi publication.',
    );
    if (!result.ok) return;
    const value = result.body as CampaignPreviewResult;
    setPreview(value);
    setGenerationKey(crypto.randomUUID());
  }

  async function generate() {
    if (!preview || !generationKey) return;
    const result = await campaignMutation(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/generate`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': generationKey },
        body: JSON.stringify({ plan_hash: preview.plan_hash }),
      },
      'Đã generate publications từ plan hiện tại.',
    );
    if (!result.ok) return;
    setPreview(null);
    setGenerationKey(null);
    await Promise.all([loadCampaign(), loadProgress()]);
  }

  async function changeStatus(action: 'pause' | 'resume' | 'cancel') {
    const result = await campaignMutation(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/${action}`,
      { method: 'POST' },
      action === 'pause'
        ? 'Đã tạm dừng campaign.'
        : action === 'resume'
          ? 'Đã tiếp tục campaign.'
          : 'Đã huỷ campaign.',
    );
    if (result.ok) await Promise.all([loadCampaign(), loadProgress()]);
  }

  if (!campaign) {
    return (
      <main className="min-h-screen bg-slate-50 p-8 text-slate-900">
        <a className="text-sm underline" href="/campaigns">
          ← Campaigns
        </a>
        <p className="mt-4 text-sm">{error ?? 'Đang tải campaign...'}</p>
      </main>
    );
  }

  const editable = campaign.status === 'draft' || campaign.status === 'paused';
  const crossPromo = campaignKind(campaign) === 'cross_promo';
  const scheduleStep = crossPromo ? 2 : 1;
  const targetsStep = crossPromo ? 3 : 2;
  const contentsStep = crossPromo ? 4 : 3;
  const previewStep = crossPromo ? 5 : 4;
  const warningCount = preview?.warnings.length ?? 0;
  const exclusionCount = preview?.excluded.length ?? 0;
  const targetPage = pages.find((page) => page.id === targetPageId) ?? null;
  const recommendedSourceIds = sourceSuggestions.map((row) => row.pageId);
  const sourceFollowers = Object.fromEntries(sourceSuggestions.map((row) => [row.pageId, row.followers]));

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <a className="text-sm underline" href="/campaigns">
              ← Campaigns
            </a>
            <h1 className="mt-2 text-2xl font-semibold">{campaign.name}</h1>
            <p className="mt-1 text-sm text-slate-600">
              Trạng thái <b>{campaign.status}</b> · {campaign.targets.length} Page ·{' '}
              {campaign.contents.length} nội dung
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {campaign.status === 'active' && (
              <button
                className="rounded border bg-white px-3 py-2 text-sm"
                disabled={busy}
                onClick={() => void changeStatus('pause')}
              >
                Pause
              </button>
            )}
            {campaign.status === 'paused' && (
              <button
                className="rounded border bg-white px-3 py-2 text-sm"
                disabled={busy}
                onClick={() => void changeStatus('resume')}
              >
                Resume
              </button>
            )}
            {['draft', 'active', 'paused'].includes(campaign.status) && (
              <button
                className="rounded border border-red-300 bg-white px-3 py-2 text-sm text-red-700"
                disabled={busy}
                onClick={() => setConfirmCancel(true)}
              >
                Cancel
              </button>
            )}
          </div>
        </header>

        {error && (
          <p className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}
        {message && <p className="mt-4 rounded border border-green-200 bg-green-50 p-3 text-sm">{message}</p>}

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-medium">Tiến độ</h2>
              <p className="mt-1 text-xs text-slate-500">Tự làm mới mỗi 10 giây khi đang mở trang.</p>
            </div>
            <button
              className="rounded border px-3 py-1 text-sm"
              type="button"
              onClick={() => void loadProgress()}
            >
              Tải lại
            </button>
          </div>
          {progress ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded border p-3 text-sm">
                Tổng publication <b>{progress.total}</b>
              </div>
              <div className="rounded border p-3 text-sm">
                Tiếp theo <b>{formatDateTime(progress.nextScheduledAt)}</b>
              </div>
              <div className="rounded border p-3 text-sm">
                Đăng gần nhất <b>{formatDateTime(progress.lastPublishedAt)}</b>
              </div>
              <CampaignProgressBadges counts={progress.counts} />
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-500">Chưa có dữ liệu tiến độ.</p>
          )}
        </section>

        {crossPromo && <CampaignGrowthCard growth={growth} onReload={() => void loadGrowth()} />}

        <CampaignWizardNav step={wizardStep} onStepChange={setWizardStep} crossPromo={crossPromo} />

        {crossPromo && (
          <section className={`mt-6 rounded-xl border bg-white p-5 ${wizardStep === 1 ? '' : 'hidden'}`}>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Bước 1</div>
            <h2 className="font-medium">Chọn Page mục tiêu</h2>
            <p className="mt-1 text-xs text-slate-500">
              Page mục tiêu sẽ được nhắc tên và gắn link trong nội dung đẩy chéo. Page này không xuất hiện
              trong danh sách Page nguồn.
            </p>
            <label className="mt-4 block text-sm">
              Page mục tiêu
              <select
                aria-label="Page mục tiêu"
                className="mt-1 w-full rounded border p-2"
                disabled={!editable}
                value={targetPageId}
                onChange={(event) => {
                  const nextTargetId = event.target.value;
                  setTargetPageId(nextTargetId);
                  setSourceSuggestions([]);
                  setPageIds([]);
                  if (nextTargetId) {
                    setWizardStep(3);
                    void loadSourceSuggestions(nextTargetId, true);
                  }
                }}
              >
                <option value="">Chọn Page mục tiêu</option>
                {pages.map((page) => (
                  <option key={page.id} value={page.id}>
                    {page.name}
                  </option>
                ))}
              </select>
            </label>
          </section>
        )}

        <section
          className={`mt-6 rounded-xl border bg-white p-5 ${wizardStep === targetsStep ? '' : 'hidden'}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Bước {targetsStep}
              </div>
              <h2 className="font-medium">{crossPromo ? 'Chọn Page nguồn' : 'Chọn Page'}</h2>
            </div>
            <button
              className="rounded border px-3 py-2 text-sm"
              disabled={busy || !editable}
              onClick={() => void saveTargets()}
            >
              Lưu targets
            </button>
          </div>
          {!editable && (
            <p className="mt-2 text-xs text-amber-700">Chỉ sửa targets khi campaign draft hoặc paused.</p>
          )}
          {crossPromo && targetPage && (
            <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
              <div className="font-medium">Page nguồn gợi ý</div>
              <p className="mt-1 text-xs text-slate-600">
                Ưu tiên cùng brand/nhóm và followers không thấp hơn {targetPage.name}. Đã tick sẵn{' '}
                {recommendedSourceIds.length} Page phù hợp.
              </p>
            </div>
          )}
          <div className={`mt-4 grid gap-4 ${crossPromo ? '' : 'lg:grid-cols-3'}`}>
            <CampaignCheckboxList
              title={crossPromo ? 'Page nguồn' : 'Page trực tiếp'}
              rows={pages
                .filter((page) => !crossPromo || page.id !== targetPageId)
                .map((page) => ({
                  id: page.id,
                  label: `${page.name} · ${page.status}${sourceFollowers[page.id] !== undefined && sourceFollowers[page.id] !== null ? ` · ${sourceFollowers[page.id]} followers` : ''}`,
                }))}
              selected={pageIds}
              onChange={setPageIds}
              disabled={!editable}
            />
            {!crossPromo && (
              <>
                <CampaignCheckboxList
                  title="Nhóm Page (resolve khi lưu)"
                  rows={groups.map((group) => ({ id: group.id, label: group.name }))}
                  selected={groupIds}
                  onChange={setGroupIds}
                  disabled={!editable}
                />
                <CampaignCheckboxList
                  title="Nhãn Page (resolve khi lưu)"
                  rows={tags.map((tag) => ({ id: tag.id, label: tag.name }))}
                  selected={tagIds}
                  onChange={setTagIds}
                  disabled={!editable}
                />
              </>
            )}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {crossPromo
              ? `Đã chọn ${pageIds.length} Page nguồn. Mỗi Page nguồn tối đa 1 bài/ngày cho cùng Page mục tiêu.`
              : `Đã chọn ${pageIds.length} Page trực tiếp · ${groupIds.length} nhóm · ${tagIds.length} nhãn. Nhóm/nhãn được API resolve thành Page cụ thể khi lưu.`}
          </p>
        </section>

        <section
          className={`mt-6 rounded-xl border bg-white p-5 ${wizardStep === contentsStep ? '' : 'hidden'}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Bước {contentsStep}
              </div>
              <h2 className="font-medium">Chọn nội dung đã approved</h2>
            </div>
            <button
              className="rounded border px-3 py-2 text-sm"
              disabled={busy || !editable}
              onClick={() => void saveContents()}
            >
              Lưu contents
            </button>
          </div>
          <CampaignCheckboxList
            title="Approved content"
            rows={contents.map((item) => ({ id: item.id, label: `${item.title} · ${item.contentType}` }))}
            selected={contentIds}
            onChange={setContentIds}
            disabled={!editable}
          />
          <CampaignContentOrder
            contents={contents}
            selected={contentIds}
            disabled={!editable}
            draggedId={draggedContentId}
            onDragStart={setDraggedContentId}
            onChange={setContentIds}
          />
        </section>

        <section
          className={`mt-6 rounded-xl border bg-white p-5 ${wizardStep === scheduleStep ? '' : 'hidden'}`}
        >
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Bước {scheduleStep}
          </div>
          <h2 className="font-medium">Lịch và phân phối</h2>
          <form className="mt-4 space-y-4" onSubmit={saveSettings}>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="text-sm md:col-span-2">
                Tên
                <input
                  className="mt-1 w-full rounded border p-2"
                  disabled={!editable}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="text-sm">
                Timezone
                <input
                  className="mt-1 w-full rounded border p-2"
                  disabled={!editable}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  required
                />
              </label>
            </div>
            <div className="grid gap-3 md:grid-cols-4">
              <label className="text-sm">
                Bắt đầu
                <input
                  className="mt-1 w-full rounded border p-2"
                  disabled={!editable}
                  type="datetime-local"
                  value={startAt}
                  onChange={(e) => setStartAt(e.target.value)}
                />
              </label>
              <label className="text-sm">
                Kết thúc
                <input
                  className="mt-1 w-full rounded border p-2"
                  disabled={!editable}
                  type="datetime-local"
                  value={endAt}
                  onChange={(e) => setEndAt(e.target.value)}
                />
              </label>
              <label className="text-sm">
                Mode
                <select
                  className="mt-1 w-full rounded border p-2"
                  disabled={!editable}
                  value={mode}
                  onChange={(e) => setMode(e.target.value as CampaignScheduleMode)}
                >
                  <option value="fixed_slots">fixed_slots</option>
                  <option value="interval">interval</option>
                </select>
              </label>
              <label className="text-sm">
                Distribution
                <select
                  className="mt-1 w-full rounded border p-2"
                  disabled={!editable}
                  value={distribution}
                  onChange={(e) => setDistribution(e.target.value as CampaignDistribution)}
                >
                  <option value="round_robin">round_robin</option>
                  <option value="all_contents_each_page">all_contents_each_page</option>
                </select>
              </label>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              {mode === 'fixed_slots' ? (
                <label className="text-sm">
                  Slots
                  <input
                    className="mt-1 w-full rounded border p-2"
                    disabled={!editable}
                    value={slots}
                    onChange={(e) => setSlots(e.target.value)}
                    placeholder="09:00,14:00"
                  />
                </label>
              ) : (
                <label className="text-sm">
                  Interval phút
                  <input
                    className="mt-1 w-full rounded border p-2"
                    disabled={!editable}
                    min={15}
                    type="number"
                    value={intervalMinutes}
                    onChange={(e) => setIntervalMinutes(e.target.value)}
                  />
                </label>
              )}
              <label className="text-sm">
                Jitter phút (0–30)
                <input
                  className="mt-1 w-full rounded border p-2"
                  disabled={!editable}
                  min={0}
                  max={30}
                  type="number"
                  value={jitterMinutes}
                  onChange={(e) => setJitterMinutes(e.target.value)}
                />
              </label>
              <label className="text-sm">
                Max/Page/ngày
                <input
                  className="mt-1 w-full rounded border p-2"
                  disabled={!editable}
                  min={1}
                  type="number"
                  value={maxPerPagePerDay}
                  onChange={(e) => setMaxPerPagePerDay(e.target.value)}
                  placeholder="Không giới hạn"
                />
              </label>
            </div>
            <div>
              <div className="text-sm font-medium">Ngày trong tuần</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((label, index) => {
                  const value = index + 1;
                  return (
                    <label className="flex items-center gap-1 rounded border px-2 py-1 text-sm" key={value}>
                      <input
                        type="checkbox"
                        disabled={!editable}
                        checked={daysOfWeek.includes(value)}
                        onChange={() => setDaysOfWeek(campaignToggleIds(daysOfWeek, value))}
                      />
                      {label}
                    </label>
                  );
                })}
              </div>
            </div>
            <button
              className="rounded border px-4 py-2"
              disabled={busy || !editable || !name.trim()}
              type="submit"
            >
              Lưu lịch
            </button>
          </form>
        </section>

        <section
          className={`mt-6 rounded-xl border bg-white p-5 ${wizardStep === previewStep ? '' : 'hidden'}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Bước {previewStep}
              </div>
              <h2 className="font-medium">Preview</h2>
              <p className="mt-1 text-xs text-slate-500">Preview chỉ đọc, không ghi publication.</p>
            </div>
            <button
              className="rounded border px-3 py-2 text-sm"
              disabled={busy || ['cancelled', 'completed'].includes(campaign.status)}
              onClick={() => void runPreview()}
            >
              Tính preview
            </button>
          </div>
          {preview && (
            <>
              <div className="mt-4 grid gap-2 sm:grid-cols-5">
                <CampaignMetric label="Pages" value={preview.counts.pages} />
                <CampaignMetric label="Contents" value={preview.counts.contents} />
                <CampaignMetric label="Planned" value={preview.counts.planned} />
                <CampaignMetric label="Warnings" value={warningCount} />
                <CampaignMetric label="Excluded" value={exclusionCount} />
              </div>
              {(warningCount > 0 || exclusionCount > 0) && (
                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <CampaignWarnings title="Cảnh báo" rows={preview.warnings} tone="warning" />
                  <CampaignWarnings title="Bị loại khỏi plan" rows={preview.excluded} tone="error" />
                </div>
              )}
              <CampaignPreviewTable plan={preview.plan} warnings={preview.warnings} />
              <div className="mt-3 break-all text-xs text-slate-500">plan_hash: {preview.plan_hash}</div>
            </>
          )}
        </section>

        <section
          className={`mt-6 rounded-xl border bg-white p-5 ${wizardStep === previewStep ? '' : 'hidden'}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-medium">Generate</h2>
              <p className="mt-1 text-xs text-slate-500">
                Dùng Idempotency-Key cố định cho preview hiện tại; retry không tạo generation trùng.
              </p>
            </div>
            <button
              className="rounded border border-green-300 bg-green-50 px-4 py-2 text-sm font-medium text-green-800"
              disabled={busy || !preview || preview.plan.length === 0 || !generationKey}
              onClick={() => void generate()}
            >
              Generate {preview ? preview.plan.length : 0} publications
            </button>
          </div>
          {preview && warningCount > 0 && (
            <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              Plan có {warningCount} cảnh báo. Generate vẫn được phép; hãy kiểm tra bảng preview trước khi
              tiếp tục.
            </p>
          )}
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <h2 className="font-medium">Generation history</h2>
          <div className="mt-3 overflow-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-2">Thời gian</th>
                  <th className="p-2">Publications</th>
                  <th className="p-2">Plan hash</th>
                </tr>
              </thead>
              <tbody>
                {campaign.generations.map((generation) => (
                  <tr className="border-b" key={generation.id}>
                    <td className="p-2 whitespace-nowrap">{formatDateTime(generation.createdAt)}</td>
                    <td className="p-2">{generation.publicationCount}</td>
                    <td className="p-2 font-mono text-xs">{generation.planHash}</td>
                  </tr>
                ))}
                {campaign.generations.length === 0 && (
                  <tr>
                    <td className="p-3 text-slate-500" colSpan={3}>
                      Chưa generate lần nào.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        <ConfirmDialog
          open={confirmCancel}
          title="Xác nhận hủy campaign"
          message="Campaign và các publication còn scheduled sẽ bị hủy. Hành động này không thể hoàn tác."
          onCancel={() => setConfirmCancel(false)}
          onConfirm={() => {
            setConfirmCancel(false);
            void changeStatus('cancel');
          }}
        />
      </div>
    </main>
  );
}

export function CampaignCheckboxList({
  title,
  rows,
  selected,
  onChange,
  disabled,
}: {
  title: string;
  rows: Array<{ id: string; label: string }>;
  selected: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const filteredRows = query.trim()
    ? rows.filter((row) => row.label.toLocaleLowerCase('vi').includes(query.trim().toLocaleLowerCase('vi')))
    : rows;
  return (
    <div className="mt-4">
      <div className="text-sm font-medium">{title}</div>
      <input
        className="mt-2 w-full rounded border p-2 text-sm"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={`Tìm ${title.toLocaleLowerCase('vi')}`}
        aria-label={`Tìm ${title}`}
      />
      <div className="mt-2 max-h-64 space-y-1 overflow-auto rounded border p-2">
        {filteredRows.map((row) => (
          <label className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-slate-50" key={row.id}>
            <input
              type="checkbox"
              disabled={disabled}
              checked={selected.includes(row.id)}
              onChange={() => onChange(campaignToggleIds(selected, row.id))}
            />
            <span className="min-w-0 truncate">{row.label}</span>
          </label>
        ))}
        {filteredRows.length === 0 && <p className="p-2 text-sm text-slate-500">Không có dữ liệu phù hợp.</p>}
      </div>
    </div>
  );
}

export function CampaignWizardNav({
  step,
  onStepChange,
  crossPromo = false,
}: {
  step: CampaignWizardStep;
  onStepChange: (step: CampaignWizardStep) => void;
  crossPromo?: boolean;
}) {
  const labels = crossPromo
    ? (['Page mục tiêu', 'Thiết lập', 'Page nguồn', 'Nội dung', 'Preview'] as const)
    : (['Thiết lập', 'Targets', 'Nội dung', 'Preview'] as const);
  return (
    <nav
      aria-label="Các bước tạo chiến dịch"
      className={`mt-6 grid gap-2 rounded-xl border bg-white p-3 ${crossPromo ? 'sm:grid-cols-5' : 'sm:grid-cols-4'}`}
    >
      {labels.map((label, index) => {
        const value = (index + 1) as CampaignWizardStep;
        return (
          <button
            key={label}
            type="button"
            aria-current={value === step ? 'step' : undefined}
            className={`rounded border px-3 py-2 text-sm ${value === step ? 'bg-slate-900 text-white' : 'bg-white'}`}
            onClick={() => onStepChange(value)}
          >
            {value}. {label}
          </button>
        );
      })}
    </nav>
  );
}

export function CampaignContentOrder({
  contents,
  selected,
  disabled,
  draggedId,
  onDragStart,
  onChange,
}: {
  contents: ContentListRow[];
  selected: string[];
  disabled?: boolean;
  draggedId: string | null;
  onDragStart: (id: string | null) => void;
  onChange: (ids: string[]) => void;
}) {
  const byId = new Map(contents.map((content) => [content.id, content]));
  return (
    <div className="mt-4">
      <div className="text-sm font-medium">Thứ tự nội dung</div>
      <p className="mt-1 text-xs text-slate-500">
        Kéo thả hoặc dùng nút lên/xuống. Thứ tự này được gửi nguyên vẹn cho API.
      </p>
      <div className="mt-2 space-y-2">
        {selected.map((id, index) => {
          const content = byId.get(id);
          return (
            <div
              key={id}
              draggable={!disabled}
              onDragStart={() => onDragStart(id)}
              onDragEnd={() => onDragStart(null)}
              onDragOver={(event: DragEvent<HTMLDivElement>) => event.preventDefault()}
              onDrop={() => {
                if (disabled || !draggedId || draggedId === id) return;
                onChange(moveCampaignContent(selected, draggedId, id));
                onDragStart(null);
              }}
              className="flex items-center gap-2 rounded border bg-slate-50 p-2 text-sm"
            >
              <span className="w-6 text-slate-500">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate">{content?.title ?? id}</span>
              <button
                type="button"
                className="rounded border bg-white px-2 py-1"
                disabled={disabled || index === 0}
                onClick={() => onChange(moveCampaignContent(selected, id, selected[index - 1]!))}
                aria-label={`Đưa ${content?.title ?? id} lên`}
              >
                ↑
              </button>
              <button
                type="button"
                className="rounded border bg-white px-2 py-1"
                disabled={disabled || index === selected.length - 1}
                onClick={() => onChange(moveCampaignContent(selected, id, selected[index + 1]!))}
                aria-label={`Đưa ${content?.title ?? id} xuống`}
              >
                ↓
              </button>
            </div>
          );
        })}
        {selected.length === 0 && <p className="text-sm text-slate-500">Chưa chọn nội dung.</p>}
      </div>
    </div>
  );
}

export function moveCampaignContent(current: string[], draggedId: string, targetId: string): string[] {
  const from = current.indexOf(draggedId);
  const to = current.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return current;
  const next = [...current];
  next.splice(from, 1);
  next.splice(to, 0, draggedId);
  return next;
}

export function campaignPreviewRowHasConflict(
  item: CampaignPreviewRow,
  warnings: CampaignWarning[],
): boolean {
  return warnings.some(
    (warning) =>
      warning.code === 'DUPLICATE_WINDOW' &&
      (!warning.pageId || warning.pageId === item.pageId) &&
      (!warning.contentId || warning.contentId === item.contentItemId) &&
      (!warning.scheduledAt || warning.scheduledAt === item.scheduledAtUtc),
  );
}

export function campaignWizardStepFromSearch(search: string): CampaignWizardStep {
  const raw = Number(new URLSearchParams(search).get('step'));
  return raw === 2 || raw === 3 || raw === 4 || raw === 5 ? raw : 1;
}

export function CampaignGrowthCard({
  growth,
  onReload,
}: {
  growth: CampaignGrowthView | null;
  onReload?: () => void;
}) {
  return (
    <section className="mt-6 rounded-xl border bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-medium">Hiệu quả đẩy chéo</h2>
          <p className="mt-1 text-xs text-slate-500">
            Theo dõi followers tại T0, T0+7, T0+14 và so với 14 ngày trước T0.
          </p>
        </div>
        {onReload && (
          <button type="button" className="rounded border px-3 py-1 text-sm" onClick={onReload}>
            Tải lại
          </button>
        )}
      </div>
      {growth ? (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <CampaignGrowthMetric label="Baseline" point={growth.baseline} />
            <CampaignGrowthMetric label="T0" point={growth.t0} />
            <CampaignGrowthMetric label="T0+7" point={growth.t7} />
            <CampaignGrowthMetric label="T0+14" point={growth.t14} />
          </div>
          <p className="mt-3 text-sm text-slate-600">
            {growth.targetPageName ?? 'Page mục tiêu'} · {growth.publishedCount} publication đã đăng · so
            baseline {formatGrowthDelta(growth.baselineComparison.delta, growth.baselineComparison.deltaPct)}
          </p>
        </>
      ) : (
        <p className="mt-3 text-sm text-slate-500">Chưa có dữ liệu growth cho Page mục tiêu.</p>
      )}
    </section>
  );
}

function CampaignGrowthMetric({ label, point }: { label: string; point: CampaignGrowthPoint }) {
  return (
    <div className="rounded border p-3 text-sm">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-semibold">{point.followers ?? '—'}</div>
      <div className="mt-1 text-xs text-slate-500">{point.date ?? 'Chưa có snapshot'}</div>
      {(point.delta !== null || point.deltaPct !== null) && (
        <div className="mt-1 text-xs">{formatGrowthDelta(point.delta, point.deltaPct)}</div>
      )}
    </div>
  );
}

export function CampaignMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded border p-3 text-sm">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
    </div>
  );
}

export function CampaignProgressBadges({ counts }: { counts: Record<string, number> }) {
  const labels: Record<string, string> = {
    scheduled: 'Đã lên lịch',
    queued: 'Đang chờ',
    processing: 'Đang đăng',
    published: 'Đã đăng',
    failed_retryable: 'Lỗi có thể thử lại',
    failed_permanent: 'Lỗi vĩnh viễn',
    needs_review: 'Cần kiểm tra',
    cancelled: 'Đã hủy',
  };
  const entries = Object.entries(counts).filter(([, count]) => count > 0);
  return (
    <div className="rounded border p-3 text-sm">
      <div className="text-xs text-slate-500">Theo trạng thái</div>
      <div className="mt-2 flex flex-wrap gap-2">
        {entries.map(([status, count]) => (
          <span
            className="rounded-full bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700"
            key={status}
          >
            {labels[status] ?? status}: {count}
          </span>
        ))}
        {entries.length === 0 ? <span className="text-xs text-slate-500">Chưa có publication</span> : null}
      </div>
    </div>
  );
}

export function CampaignPreviewTable({
  plan,
  warnings,
}: {
  plan: CampaignPreviewRow[];
  warnings: CampaignWarning[];
}) {
  return (
    <div className="mt-4 overflow-auto rounded border">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b text-left">
            <th className="p-2">Thời gian</th>
            <th className="p-2">Page</th>
            <th className="p-2">Nội dung</th>
            <th className="p-2">Nội dung sau render</th>
            <th className="p-2">Version</th>
          </tr>
        </thead>
        <tbody>
          {plan.map((item) => {
            const conflict = campaignPreviewRowHasConflict(item, warnings);
            return (
              <tr
                className={`border-b ${conflict ? 'bg-red-50 text-red-900' : ''}`}
                data-conflict={conflict ? 'true' : undefined}
                key={`${item.pageId}:${item.contentItemId}:${item.scheduledAtUtc}`}
              >
                <td className="p-2 whitespace-nowrap">{formatDateTime(item.scheduledAtUtc)}</td>
                <td className="p-2">{item.pageName}</td>
                <td className="p-2">{item.contentTitle}</td>
                <td className="max-w-xl p-2">
                  <div className="whitespace-pre-wrap break-words">
                    {campaignPreviewRendered(item).body ?? '—'}
                  </div>
                  {campaignPreviewRendered(item).link && (
                    <div className="mt-1 break-all text-xs text-slate-500">
                      {campaignPreviewRendered(item).link}
                    </div>
                  )}
                </td>
                <td className="p-2 font-mono text-xs">{item.versionId.slice(0, 8)}</td>
              </tr>
            );
          })}
          {plan.length === 0 && (
            <tr>
              <td className="p-3 text-slate-500" colSpan={5}>
                Không có item hợp lệ để generate.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function CampaignWarnings({
  title,
  rows,
  tone,
}: {
  title: string;
  rows: CampaignWarning[];
  tone: 'warning' | 'error';
}) {
  return (
    <div
      className={`rounded border p-3 text-sm ${tone === 'warning' ? 'border-amber-200 bg-amber-50' : 'border-red-200 bg-red-50'}`}
    >
      <div className="font-medium">
        {title} ({rows.length})
      </div>
      <ul className="mt-2 space-y-2">
        {rows.map((row, index) => (
          <li
            key={`${row.code}:${row.pageId ?? ''}:${row.contentId ?? ''}:${row.scheduledAt ?? ''}:${index}`}
          >
            <span className="font-mono text-xs">{row.code}</span> — {row.message}
            {row.scheduledAt ? ` · ${formatDateTime(row.scheduledAt)}` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function campaignKind(row: unknown): CampaignKind {
  return campaignRecord(row).kind === 'cross_promo' ? 'cross_promo' : 'standard';
}

export function campaignTargetPageId(row: unknown): string | null {
  const source = campaignRecord(row);
  return campaignString(source.targetPageId) ?? campaignString(source.target_page_id);
}

export function normalizeCampaignSourceSuggestions(raw: unknown): CampaignSourceSuggestion[] {
  const root = campaignRecord(raw);
  const rows = Array.isArray(root.data) ? root.data : [];
  return rows.flatMap((rawRow) => {
    const row = campaignRecord(rawRow);
    const pageId = campaignString(row.page_id) ?? campaignString(row.pageId) ?? campaignString(row.id);
    if (!pageId) return [];
    return [
      {
        pageId,
        name: campaignString(row.name) ?? pageId,
        followers: campaignNumber(row.followers),
        brandId: campaignString(row.brand_id) ?? campaignString(row.brandId),
        sameBrand: row.same_brand === true || row.sameBrand === true,
        sharedGroupIds: (Array.isArray(row.shared_group_ids)
          ? row.shared_group_ids
          : Array.isArray(row.sharedGroupIds)
            ? row.sharedGroupIds
            : []
        ).flatMap((value) => {
          const id = campaignString(value);
          return id ? [id] : [];
        }),
      },
    ];
  });
}

export function normalizeCampaignGrowth(raw: unknown): CampaignGrowthView | null {
  const root = campaignRecord(raw);
  const data = campaignRecord(root.data ?? raw);
  const campaignId = campaignString(data.campaign_id) ?? campaignString(data.campaignId);
  if (!campaignId) return null;
  const normalizePoint = (value: unknown): CampaignGrowthPoint => {
    const point = campaignRecord(value);
    return {
      date: campaignString(point.date),
      followers: campaignNumber(point.followers),
      delta: campaignNumber(point.delta),
      deltaPct: campaignNumber(point.delta_pct) ?? campaignNumber(point.deltaPct),
    };
  };
  const baselineComparison = campaignRecord(data.baseline_comparison ?? data.baselineComparison);
  return {
    campaignId,
    targetPageId: campaignString(data.target_page_id) ?? campaignString(data.targetPageId),
    targetPageName: campaignString(data.target_page_name) ?? campaignString(data.targetPageName),
    publishedCount: campaignNumber(data.published_count) ?? campaignNumber(data.publishedCount) ?? 0,
    baseline: normalizePoint(data.baseline),
    t0: normalizePoint(data.t0),
    t7: normalizePoint(data.t7),
    t14: normalizePoint(data.t14),
    baselineComparison: {
      delta: campaignNumber(baselineComparison.delta),
      deltaPct: campaignNumber(baselineComparison.delta_pct) ?? campaignNumber(baselineComparison.deltaPct),
    },
  };
}

export function campaignPreviewRendered(item: CampaignPreviewRow): {
  body: string | null;
  link: string | null;
} {
  const payload = campaignRecord(item.payload);
  return {
    body: item.renderedBody ?? item.rendered_body ?? item.message ?? campaignString(payload.message),
    link: item.renderedLink ?? item.rendered_link ?? item.link ?? campaignString(payload.link),
  };
}

export function formatGrowthDelta(delta: number | null, deltaPct: number | null): string {
  if (delta === null && deltaPct === null) return '—';
  const absolute = delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta}`;
  const percent = deltaPct === null ? '—' : `${deltaPct > 0 ? '+' : ''}${deltaPct.toFixed(1)}%`;
  return `${absolute} (${percent})`;
}

function campaignRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function campaignString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function campaignNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function campaignToggleIds<T extends string | number>(current: T[], value: T): T[] {
  return current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
}

export function campaignSettingsFromForm(input: {
  timezone: string;
  mode: CampaignScheduleMode;
  slots: string;
  intervalMinutes: string;
  daysOfWeek: number[];
  startIso: string;
  endIso?: string;
  distribution: CampaignDistribution;
  jitterMinutes: number;
  maxPerPagePerDay?: number;
}): CampaignSettingsView {
  const parsedSlots = input.slots
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (input.mode === 'fixed_slots' && parsedSlots.length === 0)
    throw new Error('Cần ít nhất một slot HH:mm.');
  const interval = Number(input.intervalMinutes);
  if (input.mode === 'interval' && (!Number.isInteger(interval) || interval < 15 || !input.endIso)) {
    throw new Error('Interval cần endAt và intervalMinutes >= 15.');
  }
  if (input.daysOfWeek.length === 0) throw new Error('Cần chọn ít nhất một ngày trong tuần.');
  const timezone = input.timezone.trim();
  if (!timezone) throw new Error('Cần timezone của tổ chức.');
  return {
    timezone,
    schedule: {
      mode: input.mode,
      ...(input.mode === 'fixed_slots' ? { slots: parsedSlots } : { intervalMinutes: interval }),
      daysOfWeek: input.daysOfWeek,
      startAt: input.startIso,
      ...(input.endIso ? { endAt: input.endIso } : {}),
    },
    distribution: input.distribution,
    jitterMinutes: input.jitterMinutes,
    ...(input.maxPerPagePerDay ? { maxPerPagePerDay: input.maxPerPagePerDay } : {}),
  };
}

export function campaignIso(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function campaignDefaultLocalStart(): string {
  return toLocalDatetime(new Date(Date.now() + 10 * 60_000).toISOString());
}

export function campaignDefaultLocalEnd(): string {
  return toLocalDatetime(new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString());
}
