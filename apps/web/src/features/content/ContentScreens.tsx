import { apiFetch } from '../../lib/api';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../../components/ui';
import { formatDateTime } from '../../lib/format';
import { validateContentPayload } from '@phobo/shared/content';
import { MediaPickerDialog } from '../media/MediaPickerDialog';
import { useAuth } from '../../lib/auth';
import type { MediaRow, MediaListResponse } from '../media/MediaScreen';
import { requireCsrf } from '../meta/MetaConnectionsScreen';
import type { PageRow } from '../pages/PagesScreen';
import { showToast } from '../../components/Toast';
import { GrokCaption, useCaptionBrands } from './GrokCaption';

export type ContentTypeName = 'text' | 'photo' | 'multi_photo' | 'link' | 'video' | 'reel' | 'story';

export const CROSS_PROMO_TEMPLATE_VARIABLES = [
  '{{target.name}}',
  '{{target.mention}}',
  '{{target.link}}',
] as const;

export interface ContentListRow {
  id: string;
  title: string;
  contentType: ContentTypeName;
  status: string;
  brandId: string | null;
  currentVersionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContentMediaLink {
  mediaAsset: {
    id: string;
    kind: 'image' | 'video';
    originalName: string;
    status: string;
    storageKey: string;
    sha256: string;
  };
}

export interface ContentVersionRow {
  id: string;
  versionNo: number;
  body: string | null;
  linkUrl: string | null;
  seedComments: string[];
  changeNote: string | null;
  createdBy: string;
  createdAt: string;
  media: ContentMediaLink[];
}

export interface ContentVariantRow {
  id: string;
  facebookPageId: string;
  bodyOverride: string | null;
  linkOverride: string | null;
  mediaMode: 'inherit' | 'override';
  facebookPage: { id: string; name: string };
  media: ContentMediaLink[];
}

export interface ApprovalRow {
  id: string;
  contentVersionId: string;
  decision: 'approved' | 'rejected';
  note: string | null;
  decidedBy: string;
  decidedAt: string;
}

export interface ContentDetailRow extends ContentListRow {
  currentVersion: ContentVersionRow | null;
  variants: ContentVariantRow[];
  versions: ContentVersionRow[];
  approvals: ApprovalRow[];
}

export function ContentCreateScreen() {
  const { can } = useAuth();
  const brands = useCaptionBrands(can('content.create'));
  const [brandId, setBrandId] = useState('');
  const navigate = useNavigate();
  const [media, setMedia] = useState<MediaRow[]>([]);
  const [title, setTitle] = useState('');
  const [newType, setNewType] = useState<ContentTypeName>('text');
  const [body, setBody] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [seedComments, setSeedComments] = useState('');
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isDraftDirty = Boolean(
    title.trim() || body.trim() || linkUrl.trim() || seedComments.trim() || mediaIds.length,
  );
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      isDraftDirty && !busy && currentLocation.pathname !== nextLocation.pathname,
  );

  useEffect(() => {
    void loadReadyMedia();
  }, []);

  useEffect(() => {
    if (!isDraftDirty || busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isDraftDirty, busy]);

  async function loadReadyMedia() {
    const response = await apiFetch('/api/v1/media?status=ready', { credentials: 'include' });
    if (!response.ok) return;
    const result = (await response.json()) as MediaListResponse;
    setMedia(result.data ?? []);
  }

  async function createContent(e: FormEvent) {
    e.preventDefault();
    const issues = validateContentPayload(newType, {
      body,
      linkUrl,
      seedComments: splitLines(seedComments),
      media: media
        .filter((item) => mediaIds.includes(item.id))
        .map((item) => ({ id: item.id, kind: item.kind, status: item.status })),
    });
    if (issues.length) {
      setError(issues.map((issue) => issue.message).join(' · '));
      return;
    }
    if (['video', 'reel', 'story'].includes(newType)) {
      const matchingMedia = media.filter((item) => mediaIds.includes(item.id));
      if (
        matchingMedia.length !== 1 ||
        ((newType === 'video' || newType === 'reel') && matchingMedia[0]?.kind !== 'video') ||
        (newType !== 'story' && linkUrl.trim())
      ) {
        setError(
          'Video/Reel yêu cầu đúng một video ready và không có URL liên kết; Story yêu cầu đúng một ảnh hoặc video ready.',
        );
        return;
      }
    }
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch('/api/v1/content', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({
          title: title.trim(),
          brand_id: brandId || null,
          content_type: newType,
          body: body || null,
          link_url: linkUrl || null,
          seed_comments: splitLines(seedComments),
          media_ids: mediaIds,
        }),
      });
      const result = (await response.json()) as { data?: ContentListRow; error?: { message?: string } };
      if (!response.ok) {
        const failure = result.error?.message ?? 'Không tạo được nội dung.';
        setError(failure);
        showToast(failure, 'error');
        return;
      }
      showToast('Đã tạo nội dung và version 1.', 'success');
      if (result.data?.id) navigate('/content/' + encodeURIComponent(result.data.id));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      {blocker.state === 'blocked' && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Nội dung chưa lưu"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="max-w-md space-y-4 rounded-xl bg-white p-6 shadow-xl">
            <h2 className="font-semibold">Nội dung chưa lưu</h2>
            <p className="text-sm">Rời trang sẽ mất bản nháp đang soạn. Bạn muốn tiếp tục?</p>
            <div className="flex justify-end gap-3">
              <button type="button" className="rounded border px-3 py-2" onClick={() => blocker.reset()}>
                Tiếp tục soạn
              </button>
              <button
                type="button"
                className="rounded bg-red-700 px-3 py-2 text-white"
                onClick={() => blocker.proceed()}
              >
                Rời trang
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="mx-auto max-w-5xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Tạo nội dung</h1>
            <p className="mt-1 text-sm text-slate-600">Tạo bản nháp mới rồi chuyển sang quy trình duyệt.</p>
          </div>
          <Link className="text-sm underline" to="/content">
            ← Danh sách nội dung
          </Link>
        </div>
        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}
        <section className="mt-6 rounded-xl border bg-white p-5">
          <form className="space-y-4" onSubmit={createContent}>
            <div className="grid gap-3 md:grid-cols-2">
              <input
                className="rounded border p-2"
                placeholder="Tiêu đề"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
              <select
                aria-label="Loại nội dung"
                className="rounded border p-2"
                value={newType}
                onChange={(e) => {
                  setNewType(e.target.value as ContentTypeName);
                  setMediaIds([]);
                  if (['video', 'reel', 'story'].includes(e.target.value)) setLinkUrl('');
                }}
              >
                {['text', 'photo', 'multi_photo', 'link', 'video', 'reel', 'story'].map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </div>
            {brands.length > 0 && (
              <label className="block text-sm">
                Thương hiệu
                <select
                  className="ml-2 rounded border p-2"
                  value={brandId}
                  onChange={(e) => setBrandId(e.target.value)}
                >
                  <option value="">Chọn thương hiệu</option>
                  {brands.map((brand) => (
                    <option key={brand.id} value={brand.id}>
                      {brand.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {can('content.create') && (
              <GrokCaption key={brandId} brandId={brandId} body={body} onChange={setBody} />
            )}
            <textarea
              className="min-h-28 w-full rounded border p-2"
              placeholder="Body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <ContentTemplateVariablesHint />
            {!['video', 'reel', 'story'].includes(newType) && (
              <input
                className="w-full rounded border p-2"
                placeholder="https://..."
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
              />
            )}
            <textarea
              className="min-h-20 w-full rounded border p-2"
              placeholder="Seed comments, mỗi dòng một comment"
              value={seedComments}
              onChange={(e) => setSeedComments(e.target.value)}
            />
            {['video', 'reel', 'story'].includes(newType) && (
              <p className="text-sm text-slate-600">
                {newType === 'story'
                  ? 'Story: chọn đúng một video hoặc ảnh. File phải được xử lý xong (ready).'
                  : 'Video/Reel: chọn đúng một video ready. Reel tối đa 90 giây; định dạng dọc 9:16 được khuyến nghị.'}
              </p>
            )}
            <MediaPicker
              rows={
                newType === 'video' || newType === 'reel'
                  ? media.filter((item) => item.kind === 'video')
                  : media
              }
              selected={mediaIds}
              onChange={(ids) =>
                setMediaIds(['video', 'reel', 'story'].includes(newType) ? ids.slice(-1) : ids)
              }
              onRefresh={() => void loadReadyMedia()}
              kind={
                ['photo', 'multi_photo'].includes(newType)
                  ? 'image'
                  : ['video', 'reel'].includes(newType)
                    ? 'video'
                    : undefined
              }
              single={['photo', 'video', 'reel', 'story'].includes(newType)}
            />
            <button
              className="rounded border px-4 py-2"
              disabled={busy || !title.trim() || !can('content.create')}
              type="submit"
            >
              {busy ? 'Đang lưu...' : 'Tạo nội dung'}
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}

export function ContentListScreen() {
  const { can } = useAuth();
  const [rows, setRows] = useState<ContentListRow[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [contentType, setContentType] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadContent();
  }, []);

  async function loadContent(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    const query = new URLSearchParams();
    if (q.trim()) query.set('q', q.trim());
    if (status) query.set('status', status);
    if (contentType) query.set('content_type', contentType);
    const response = await apiFetch('/api/v1/content' + (query.size ? '?' + query.toString() : ''), {
      credentials: 'include',
    });
    const result = (await response.json()) as { data?: ContentListRow[]; error?: { message?: string } };
    if (!response.ok) return setError(result.error?.message ?? 'Không tải được danh sách nội dung.');
    setRows(result.data ?? []);
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Nội dung</h1>
            <p className="mt-1 text-sm text-slate-600">
              Version bất biến, duyệt đúng version và variant theo Page.
            </p>
          </div>
          <div className="flex flex-wrap gap-3 text-sm">
            {can('content.create') && (
              <Link className="rounded bg-slate-900 px-4 py-2 font-medium text-white" to="/content/new">
                Tạo nội dung
              </Link>
            )}
            <Link className="underline" to="/media">
              Kho media
            </Link>
            <Link className="underline" to="/">
              Về trang chính
            </Link>
          </div>
        </div>

        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}
        <section className="mt-6 rounded-xl border bg-white p-5">
          <form className="grid gap-3 md:grid-cols-4" onSubmit={loadContent}>
            <input
              className="rounded border p-2"
              placeholder="Tìm tiêu đề"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <select className="rounded border p-2" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Mọi trạng thái</option>
              {['draft', 'pending_approval', 'approved', 'rejected', 'archived'].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
            <select
              className="rounded border p-2"
              value={contentType}
              onChange={(e) => setContentType(e.target.value)}
            >
              <option value="">Mọi loại</option>
              {['text', 'photo', 'multi_photo', 'link', 'video', 'reel', 'story'].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
            <button className="rounded border px-3 py-2" type="submit">
              Lọc
            </button>
          </form>
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-3">Tiêu đề</th>
                  <th className="p-3">Loại</th>
                  <th className="p-3">Version / Trạng thái duyệt</th>
                  <th className="p-3">Cập nhật</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr className="border-b" key={row.id}>
                    <td className="p-3">
                      <a className="font-medium underline" href={'/content/' + encodeURIComponent(row.id)}>
                        {row.title}
                      </a>
                    </td>
                    <td className="p-3">{row.contentType}</td>
                    <td className="p-3">
                      <span className="block text-sm">
                        {row.currentVersionId ? 'Version hiện tại' : 'Chưa có version'}
                      </span>
                      <span className="text-xs text-slate-500">{contentApprovalLabel(row.status)}</span>
                    </td>
                    <td className="p-3 whitespace-nowrap" title={row.updatedAt}>
                      {formatDateTime(row.updatedAt)}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td className="p-4 text-slate-500" colSpan={4}>
                      Chưa có nội dung phù hợp.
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

export function contentApprovalLabel(status: string): string {
  const labels: Record<string, string> = {
    draft: 'Bản nháp',
    pending_approval: 'Chờ duyệt',
    approved: 'Đã duyệt',
    rejected: 'Đã từ chối',
    archived: 'Đã lưu trữ',
  };
  return labels[status] ?? status;
}

export function ContentDetailScreen({ itemId }: { itemId: string }) {
  const { can } = useAuth();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [item, setItem] = useState<ContentDetailRow | null>(null);
  const [media, setMedia] = useState<MediaRow[]>([]);
  const [pages, setPages] = useState<PageRow[]>([]);
  const [body, setBody] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [seedComments, setSeedComments] = useState('');
  const [changeNote, setChangeNote] = useState('');
  const [versionMediaIds, setVersionMediaIds] = useState<string[]>([]);
  const [pageId, setPageId] = useState('');
  const [variantBody, setVariantBody] = useState('');
  const [variantLink, setVariantLink] = useState('');
  const [variantMediaMode, setVariantMediaMode] = useState<'inherit' | 'override'>('inherit');
  const [variantMediaIds, setVariantMediaIds] = useState<string[]>([]);
  const [rejectNote, setRejectNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [compareVersions, setCompareVersions] = useState<[string, string]>(['', '']);

  useEffect(() => {
    void loadAll();
  }, [itemId]);

  async function loadAll() {
    setError(null);
    const [contentResponse, mediaResponse, pagesResponse] = await Promise.all([
      apiFetch('/api/v1/content/' + encodeURIComponent(itemId), { credentials: 'include' }),
      apiFetch('/api/v1/media?status=ready', { credentials: 'include' }),
      apiFetch('/api/v1/pages?status=active', { credentials: 'include' }),
    ]);
    const contentBody = (await contentResponse.json()) as {
      data?: ContentDetailRow;
      error?: { message?: string };
    };
    if (!contentResponse.ok || !contentBody.data) {
      setError(contentBody.error?.message ?? 'Không tải được nội dung.');
      return;
    }
    setItem(contentBody.data);
    const current = contentBody.data.currentVersion;
    setBody(current?.body ?? '');
    setLinkUrl(current?.linkUrl ?? '');
    setSeedComments((current?.seedComments ?? []).join('\n'));
    setVersionMediaIds(current?.media.map((row) => row.mediaAsset.id) ?? []);
    if (mediaResponse.ok) setMedia(((await mediaResponse.json()) as MediaListResponse).data ?? []);
    if (pagesResponse.ok) {
      const pageRows = ((await pagesResponse.json()) as { data?: PageRow[] }).data ?? [];
      setPages(pageRows);
      setPageId((currentPage) => currentPage || pageRows[0]?.id || '');
    }
  }

  async function refreshReadyMedia() {
    const response = await apiFetch('/api/v1/media?status=ready');
    if (response.ok) setMedia(((await response.json()) as MediaListResponse).data ?? []);
  }

  useEffect(() => {
    const variant = item?.variants.find((row) => row.facebookPageId === pageId);
    setVariantBody(variant?.bodyOverride ?? '');
    setVariantLink(variant?.linkOverride ?? '');
    setVariantMediaMode(variant?.mediaMode ?? 'inherit');
    setVariantMediaIds(variant?.media.map((row) => row.mediaAsset.id) ?? []);
  }, [item, pageId]);

  async function mutate(url: string, method: string, payload?: unknown, success = 'Đã cập nhật.') {
    const csrf = requireCsrf(setError);
    if (!csrf) return false;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch(url, {
        method,
        credentials: 'include',
        headers: {
          ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
          'x-csrf-token': csrf,
        },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      });
      const result = (await response.json()) as { error?: { code?: string; message?: string } };
      if (!response.ok) {
        const failure =
          (result.error?.code ? result.error.code + ': ' : '') +
          (result.error?.message ?? 'Yêu cầu thất bại.');
        setError(failure);
        showToast(failure, 'error');
        return false;
      }
      setMessage(success);
      showToast(success, 'success');
      await loadAll();
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function createVersion(e: FormEvent) {
    e.preventDefault();
    await mutate(
      '/api/v1/content/' + encodeURIComponent(itemId) + '/versions',
      'POST',
      {
        body: body || null,
        link_url: linkUrl || null,
        seed_comments: splitLines(seedComments),
        media_ids: versionMediaIds,
        change_note: changeNote || null,
      },
      'Đã tạo version mới; nội dung quay về draft.',
    );
    setChangeNote('');
  }

  async function saveVariant(e: FormEvent) {
    e.preventDefault();
    if (!pageId) return;
    await mutate(
      '/api/v1/content/' + encodeURIComponent(itemId) + '/variants/' + encodeURIComponent(pageId),
      'PUT',
      {
        body_override: variantBody || null,
        link_override: variantLink || null,
        media_mode: variantMediaMode,
        media_ids: variantMediaMode === 'override' ? variantMediaIds : [],
      },
      'Đã lưu variant cho Page.',
    );
  }

  if (!item) {
    return (
      <main className="min-h-screen bg-slate-50 p-8">
        {error ? <p className="text-red-700">{error}</p> : 'Đang tải...'}
      </main>
    );
  }

  const currentVersionId = item.currentVersionId ?? '';
  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">{item.title}</h1>
            <p className="mt-1 text-sm text-slate-600">
              {item.contentType} · {item.status} · current v{item.currentVersion?.versionNo ?? '-'}
            </p>
          </div>
          <Link className="text-sm underline" to="/content">
            Về danh sách
          </Link>
        </div>
        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}
        {message && (
          <p className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm">{message}</p>
        )}

        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border bg-white p-5">
            <h2 className="font-medium">Tạo version mới</h2>
            <form className="mt-4 space-y-3" onSubmit={createVersion}>
              {can('content.create') && can('content.edit') && item.brandId && (
                <GrokCaption key={item.brandId} brandId={item.brandId} body={body} onChange={setBody} />
              )}
              <textarea
                className="min-h-32 w-full rounded border p-2"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Body"
              />
              <ContentTemplateVariablesHint />
              <input
                className="w-full rounded border p-2"
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                placeholder="Link URL"
              />
              <textarea
                className="min-h-20 w-full rounded border p-2"
                value={seedComments}
                onChange={(e) => setSeedComments(e.target.value)}
                placeholder="Seed comments, mỗi dòng một comment"
              />
              <MediaPicker
                rows={media}
                selected={versionMediaIds}
                onChange={setVersionMediaIds}
                onRefresh={() => void refreshReadyMedia()}
              />
              <input
                className="w-full rounded border p-2"
                value={changeNote}
                onChange={(e) => setChangeNote(e.target.value)}
                placeholder="Ghi chú thay đổi"
              />
              <button
                className="rounded border px-3 py-2"
                disabled={busy || !can('content.edit')}
                type="submit"
              >
                Tạo version
              </button>
            </form>
          </section>

          <section className="rounded-xl border bg-white p-5">
            <h2 className="font-medium">Variant theo Page</h2>
            <form className="mt-4 space-y-3" onSubmit={saveVariant}>
              <select
                className="w-full rounded border p-2"
                value={pageId}
                onChange={(e) => setPageId(e.target.value)}
              >
                <option value="">Chọn Page</option>
                {pages.map((page) => (
                  <option value={page.id} key={page.id}>
                    {page.name}
                  </option>
                ))}
              </select>
              <textarea
                className="min-h-24 w-full rounded border p-2"
                value={variantBody}
                onChange={(e) => setVariantBody(e.target.value)}
                placeholder="Body override (để trống = inherit body)"
              />
              <input
                className="w-full rounded border p-2"
                value={variantLink}
                onChange={(e) => setVariantLink(e.target.value)}
                placeholder="Link override"
              />
              <select
                className="w-full rounded border p-2"
                value={variantMediaMode}
                onChange={(e) => setVariantMediaMode(e.target.value as 'inherit' | 'override')}
              >
                <option value="inherit">inherit media</option>
                <option value="override">override media</option>
              </select>
              {variantMediaMode === 'override' && (
                <MediaPicker
                  rows={media}
                  selected={variantMediaIds}
                  onChange={setVariantMediaIds}
                  onRefresh={() => void refreshReadyMedia()}
                />
              )}
              <button
                className="rounded border px-3 py-2"
                disabled={busy || !pageId || !can('content.edit')}
                type="submit"
              >
                Lưu variant
              </button>
            </form>
          </section>
        </div>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <h2 className="font-medium">Quy trình duyệt</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              className="rounded border px-3 py-2"
              disabled={busy || item.status !== 'draft' || !can('content.edit')}
              onClick={() =>
                void mutate(
                  '/api/v1/content/' + encodeURIComponent(itemId) + '/submit',
                  'POST',
                  undefined,
                  'Đã gửi duyệt.',
                )
              }
            >
              Gửi duyệt
            </button>
            <button
              className="rounded border px-3 py-2"
              disabled={busy || item.status !== 'pending_approval' || !can('content.approve')}
              onClick={() =>
                void mutate(
                  '/api/v1/content/' + encodeURIComponent(itemId) + '/approve',
                  'POST',
                  { version_id: currentVersionId },
                  'Đã duyệt current version.',
                )
              }
            >
              Duyệt
            </button>
            <button
              className="rounded border px-3 py-2"
              disabled={
                busy || item.status !== 'pending_approval' || !rejectNote.trim() || !can('content.approve')
              }
              onClick={() =>
                void mutate(
                  '/api/v1/content/' + encodeURIComponent(itemId) + '/reject',
                  'POST',
                  { version_id: currentVersionId, note: rejectNote.trim() },
                  'Đã từ chối current version.',
                )
              }
            >
              Từ chối
            </button>
            <input
              className="min-w-64 flex-1 rounded border p-2"
              placeholder="Lý do từ chối"
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
            />
            <button
              className="rounded border px-3 py-2"
              disabled={busy || item.status === 'archived' || !can('content.edit')}
              onClick={() => setArchiveOpen(true)}
            >
              Archive
            </button>
            <ConfirmDialog
              open={archiveOpen}
              title="Lưu trữ nội dung?"
              message={`Lưu trữ “${item.title}” sẽ ngừng sử dụng nội dung này trong các chiến dịch mới.`}
              onCancel={() => setArchiveOpen(false)}
              onConfirm={() => {
                setArchiveOpen(false);
                void mutate(
                  '/api/v1/content/' + encodeURIComponent(itemId) + '/archive',
                  'POST',
                  undefined,
                  'Đã archive nội dung.',
                );
              }}
            />
          </div>
        </section>

        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border bg-white p-5">
            <h2 className="font-medium">Lịch sử version</h2>
            {item.versions.length >= 2 && (
              <div className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3 text-sm">
                <p className="font-medium">So sánh nội dung hai version</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {[0, 1].map((index) => (
                    <label key={index}>
                      Version {index + 1}
                      <select
                        className="ml-2 rounded border bg-white px-2 py-1"
                        value={compareVersions[index] || item.versions[index]?.id || ''}
                        onChange={(event) =>
                          setCompareVersions((current) =>
                            index === 0 ? [event.target.value, current[1]] : [current[0], event.target.value],
                          )
                        }
                      >
                        {item.versions.map((version) => (
                          <option key={version.id} value={version.id}>
                            v{version.versionNo}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {[0, 1].map((index) => (
                    <pre
                      key={index}
                      className="min-h-20 whitespace-pre-wrap rounded border bg-white p-3 text-xs"
                    >
                      {item.versions.find(
                        (version) => version.id === (compareVersions[index] || item.versions[index]?.id),
                      )?.body || 'Không có nội dung'}
                    </pre>
                  ))}
                </div>
              </div>
            )}
            <div className="mt-3 space-y-3">
              {item.versions.map((version) => (
                <article className="rounded border p-3 text-sm" key={version.id}>
                  <div className="font-medium">
                    v{version.versionNo} {version.id === item.currentVersionId ? '· current' : ''}
                  </div>
                  <div className="mt-1 whitespace-pre-wrap text-slate-700">{version.body || '—'}</div>
                  <div className="mt-1 text-xs text-slate-500">
                    <time title={version.createdAt}>{formatDateTime(version.createdAt)}</time> ·{' '}
                    {version.changeNote || 'không có ghi chú'}
                  </div>
                </article>
              ))}
            </div>
          </section>
          <section className="rounded-xl border bg-white p-5">
            <h2 className="font-medium">Lịch sử duyệt</h2>
            <div className="mt-3 space-y-3">
              {item.approvals.map((approval) => (
                <article className="rounded border p-3 text-sm" key={approval.id}>
                  <div className="font-medium">{approval.decision}</div>
                  <div className="font-mono text-xs">{approval.contentVersionId}</div>
                  <div className="mt-1 text-slate-600">
                    {approval.note || '—'} ·{' '}
                    <time title={approval.decidedAt}>{formatDateTime(approval.decidedAt)}</time>
                  </div>
                </article>
              ))}
              {item.approvals.length === 0 && (
                <p className="text-sm text-slate-500">Chưa có quyết định duyệt.</p>
              )}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

export function MediaPicker({
  rows,
  selected,
  onChange,
  onRefresh,
  kind,
  single,
}: {
  rows: MediaRow[];
  selected: string[];
  onChange: (ids: string[]) => void;
  onRefresh?: () => void;
  kind?: 'image' | 'video';
  single?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <div className="text-sm font-medium">Media đã sẵn sàng</div>
        <button
          type="button"
          className="rounded border bg-white px-3 py-2 text-sm"
          onClick={() => setOpen(true)}
        >
          Mở thư viện / tải file
        </button>
      </div>
      <div className="mt-2 grid max-h-48 gap-2 overflow-auto rounded border p-2 sm:grid-cols-2">
        {rows.map((row) => (
          <label className="flex items-center gap-2 text-sm" key={row.id}>
            <input
              type="checkbox"
              checked={selected.includes(row.id)}
              onChange={() =>
                onChange(
                  selected.includes(row.id) ? selected.filter((id) => id !== row.id) : [...selected, row.id],
                )
              }
            />
            <span className="truncate">
              {row.kind} · {row.original_name}
            </span>
            {row.kind === 'video' && selected.includes(row.id) && (
              <video
                aria-label={`Xem trước ${row.original_name}`}
                className="max-h-40 w-36 rounded bg-slate-900"
                src={`/api/v1/media/${encodeURIComponent(row.id)}/file`}
                controls
                preload="metadata"
                playsInline
              />
            )}
          </label>
        ))}
        {rows.length === 0 && <span className="text-sm text-slate-500">Chưa có media ready.</span>}
      </div>
      <MediaPickerDialog
        open={open}
        selected={selected}
        onChange={onChange}
        onClose={() => {
          setOpen(false);
          onRefresh?.();
        }}
        kind={kind}
        single={single}
      />
    </div>
  );
}

export function ContentTemplateVariablesHint() {
  return (
    <p className="text-xs text-slate-500">
      Biến dành cho chiến dịch Đẩy chéo:{' '}
      {CROSS_PROMO_TEMPLATE_VARIABLES.map((variable, index) => (
        <span key={variable}>
          {index > 0 ? ' · ' : ''}
          <code>{variable}</code>
        </span>
      ))}
      . Các biến được render theo Page mục tiêu khi preview/generate.
    </p>
  );
}

export function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}
