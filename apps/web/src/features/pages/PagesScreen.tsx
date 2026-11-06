import { apiFetch } from '../../lib/api';
import { useEffect, useState, type FormEvent } from 'react';
import { requireCsrf } from '../meta/MetaConnectionsScreen';
import { useAuth } from '../../lib/auth';

export interface PageRelation {
  id: string;
  name: string;
}

export interface PageCapabilities {
  canPublish?: boolean;
  canReadInsights?: boolean;
  canManageEngagement?: boolean;
}

export interface PageRow {
  id: string;
  name: string;
  provider_page_id: string;
  brand_id: string | null;
  brand: PageRelation | null;
  groups: PageRelation[];
  tags: PageRelation[];
  capabilities: PageCapabilities;
  capability_checked_at: string | null;
  status: string;
}

export interface PageGroupRow {
  id: string;
  name: string;
  sortOrder: number;
}

export interface PageTagRow {
  id: string;
  name: string;
}

export interface BrandRow {
  id: string;
  name: string;
}

export interface GrantRow {
  membership_id: string;
  permissions: string[];
}

export function PagesScreen() {
  const { can } = useAuth();
  const [pages, setPages] = useState<PageRow[]>([]);
  const [groups, setGroups] = useState<PageGroupRow[]>([]);
  const [tags, setTags] = useState<PageTagRow[]>([]);
  const [brands, setBrands] = useState<BrandRow[]>([]);
  const [pageId, setPageId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [groupMemberIds, setGroupMemberIds] = useState<string[]>([]);
  const [pageTagIds, setPageTagIds] = useState<string[]>([]);
  const [grantsJson, setGrantsJson] = useState('[]');
  const [newGroupName, setNewGroupName] = useState('');
  const [newTagName, setNewTagName] = useState('');
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([]);
  const [bulkTagId, setBulkTagId] = useState('');
  const [bulkProgress, setBulkProgress] = useState('');

  useEffect(() => {
    void Promise.all([loadPages(), loadOrganizationLists()]);
  }, []);

  useEffect(() => {
    const page = pages.find((row) => row.id === pageId);
    setPageTagIds(page?.tags.map((tag) => tag.id) ?? []);
    if (!pageId) return;
    void apiFetch(`/api/v1/pages/${encodeURIComponent(pageId)}/grants`, { credentials: 'include' }).then(
      async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { data: GrantRow[] };
        setGrantsJson(
          JSON.stringify(
            body.data.map((grant) => ({
              membership_id: grant.membership_id,
              permissions: grant.permissions,
            })),
            null,
            2,
          ),
        );
      },
    );
  }, [pageId, pages]);

  useEffect(() => {
    if (!groupId) {
      setGroupMemberIds([]);
      return;
    }
    setGroupMemberIds(
      pages.filter((page) => page.groups.some((group) => group.id === groupId)).map((page) => page.id),
    );
  }, [groupId, pages]);

  async function loadOrganizationLists() {
    const [groupsRes, tagsRes, brandsRes] = await Promise.all([
      apiFetch('/api/v1/page-groups', { credentials: 'include' }),
      apiFetch('/api/v1/page-tags', { credentials: 'include' }),
      apiFetch('/api/v1/org/brands', { credentials: 'include' }),
    ]);
    if (groupsRes.ok) {
      const body = (await groupsRes.json()) as { data?: PageGroupRow[] };
      setGroups(body.data ?? []);
      setGroupId((current) => current || body.data?.[0]?.id || '');
    }
    if (tagsRes.ok) {
      const body = (await tagsRes.json()) as { data?: PageTagRow[] };
      setTags(body.data ?? []);
    }
    if (brandsRes.ok) setBrands((await brandsRes.json()) as BrandRow[]);
  }

  async function loadPages() {
    setError(null);
    const query = new URLSearchParams();
    if (q.trim()) query.set('q', q.trim());
    if (statusFilter) query.set('status', statusFilter);
    if (groupFilter) query.set('group_id', groupFilter);
    if (tagFilter) query.set('tag_id', tagFilter);
    if (brandFilter) query.set('brand_id', brandFilter);
    const response = await apiFetch(`/api/v1/pages${query.size ? `?${query.toString()}` : ''}`, {
      credentials: 'include',
    });
    if (!response.ok) {
      setError(response.status === 401 ? 'Cần đăng nhập trước khi mở /pages.' : 'Không tải được Pages.');
      return;
    }
    const body = (await response.json()) as { data: PageRow[] };
    setPages(body.data);
    setPageId((current) =>
      body.data.some((page) => page.id === current) ? current : body.data[0]?.id || '',
    );
  }

  function exportUrl() {
    const query = new URLSearchParams();
    if (q.trim()) query.set('q', q.trim());
    if (statusFilter) query.set('status', statusFilter);
    if (groupFilter) query.set('group_id', groupFilter);
    if (tagFilter) query.set('tag_id', tagFilter);
    if (brandFilter) query.set('brand_id', brandFilter);
    return `/api/v1/pages/export.csv${query.size ? `?${query.toString()}` : ''}`;
  }

  async function mutate(url: string, init: RequestInit, successMessage: string) {
    const csrf = requireCsrf(setError);
    if (!csrf) return false;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch(url, {
        ...init,
        credentials: 'include',
        headers: {
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          'x-csrf-token': csrf,
          ...(init.headers ?? {}),
        },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(body.error?.message ?? `Yêu cầu thất bại (HTTP ${response.status}).`);
        return false;
      }
      setMessage(successMessage);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Yêu cầu thất bại.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createGroup(e: FormEvent) {
    e.preventDefault();
    const name = newGroupName.trim();
    if (!name) return;
    if (
      await mutate(
        '/api/v1/page-groups',
        { method: 'POST', body: JSON.stringify({ name }) },
        'Đã tạo nhóm Page.',
      )
    ) {
      setNewGroupName('');
      await loadOrganizationLists();
      await loadPages();
    }
  }

  async function deleteGroup(id: string) {
    if (!window.confirm('Xóa nhóm Page này?')) return;
    if (
      await mutate(`/api/v1/page-groups/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'Đã xóa nhóm Page.')
    ) {
      if (groupId === id) setGroupId('');
      await loadOrganizationLists();
      await loadPages();
    }
  }

  async function saveGroupMembers() {
    if (!groupId) return;
    if (
      await mutate(
        `/api/v1/page-groups/${encodeURIComponent(groupId)}/members`,
        { method: 'PUT', body: JSON.stringify({ page_ids: groupMemberIds }) },
        'Đã cập nhật thành viên nhóm.',
      )
    ) {
      await loadPages();
    }
  }

  async function createTag(e: FormEvent) {
    e.preventDefault();
    const name = newTagName.trim();
    if (!name) return;
    if (
      await mutate(
        '/api/v1/page-tags',
        { method: 'POST', body: JSON.stringify({ name }) },
        'Đã tạo nhãn Page.',
      )
    ) {
      setNewTagName('');
      await loadOrganizationLists();
    }
  }

  async function deleteTag(id: string) {
    if (!window.confirm('Xóa nhãn Page này?')) return;
    if (
      await mutate(`/api/v1/page-tags/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'Đã xóa nhãn Page.')
    ) {
      await loadOrganizationLists();
      await loadPages();
    }
  }

  async function savePageTags() {
    if (!pageId) return;
    if (
      await mutate(
        `/api/v1/pages/${encodeURIComponent(pageId)}/tags`,
        { method: 'PUT', body: JSON.stringify({ tag_ids: pageTagIds }) },
        'Đã cập nhật nhãn cho Page.',
      )
    ) {
      await loadPages();
    }
  }

  async function addTagToSelected() {
    if (!bulkTagId || selectedPageIds.length === 0 || !can('page.tag.manage')) return;
    setBusy(true);
    setError(null);
    let completed = 0;
    const failures: string[] = [];
    try {
      for (const id of selectedPageIds) {
        const page = pages.find((item) => item.id === id);
        if (!page) continue;
        const ids = [...new Set([...page.tags.map((tag) => tag.id), bulkTagId])];
        try {
          const response = await apiFetch(`/api/v1/pages/${encodeURIComponent(id)}/tags`, {
            method: 'PUT',
            body: JSON.stringify({ tag_ids: ids }),
          });
          if (!response.ok) failures.push(page.name);
        } catch {
          failures.push(page.name);
        }
        completed++;
        setBulkProgress(`${completed}/${selectedPageIds.length} Page`);
      }
      setMessage(
        failures.length
          ? `Đã xử lý ${completed} Page; lỗi: ${failures.join(', ')}`
          : `Đã gắn nhãn cho ${completed} Page.`,
      );
      setSelectedPageIds([]);
      await loadPages();
    } finally {
      setBusy(false);
    }
  }

  async function recheck(page: PageRow) {
    if (
      await mutate(
        `/api/v1/pages/${encodeURIComponent(page.id)}/recheck-capabilities`,
        { method: 'POST' },
        `Đã kiểm tra lại quyền của ${page.name}.`,
      )
    ) {
      await loadPages();
    }
  }

  async function updateBrand(page: PageRow, brandId: string) {
    if (
      await mutate(
        `/api/v1/pages/${encodeURIComponent(page.id)}`,
        { method: 'PATCH', body: JSON.stringify({ brand_id: brandId || null }) },
        'Đã cập nhật brand của Page.',
      )
    ) {
      await loadPages();
    }
  }

  async function saveGrants(e: FormEvent) {
    e.preventDefault();
    try {
      const grants = JSON.parse(grantsJson) as unknown;
      await mutate(
        `/api/v1/pages/${encodeURIComponent(pageId)}/grants`,
        { method: 'PUT', body: JSON.stringify({ grants }) },
        'Đã cập nhật page grants.',
      );
    } catch {
      setError('JSON grants không hợp lệ.');
    }
  }

  function toggleId(setter: (value: string[]) => void, current: string[], id: string) {
    setter(current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Facebook Pages</h1>
            <p className="mt-1 text-sm text-slate-600">
              Theo dõi quyền, nhóm, nhãn, brand và trạng thái từng Page.
            </p>
          </div>
          <div className="flex gap-3">
            <a className="rounded border bg-white px-3 py-2 text-sm" href={exportUrl()}>
              Xuất CSV
            </a>
            <a className="px-3 py-2 text-sm underline" href="/">
              Về trang chính
            </a>
          </div>
        </div>

        {message && <p className="mt-4 rounded border border-green-200 bg-green-50 p-3 text-sm">{message}</p>}
        {error && (
          <p className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}

        <form
          className="mt-6 grid gap-3 rounded-xl border bg-white p-4 md:grid-cols-6"
          onSubmit={(event) => {
            event.preventDefault();
            void loadPages();
          }}
        >
          <input
            className="rounded border p-2 md:col-span-2"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="Tìm theo tên hoặc Page ID"
          />
          <select
            className="rounded border p-2"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">Mọi trạng thái</option>
            <option value="active">active</option>
            <option value="limited">limited</option>
            <option value="disconnected">disconnected</option>
          </select>
          <select
            className="rounded border p-2"
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
          >
            <option value="">Mọi nhóm</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
          <select
            className="rounded border p-2"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
          >
            <option value="">Mọi nhãn</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <select
              className="min-w-0 flex-1 rounded border p-2"
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value)}
            >
              <option value="">Mọi brand</option>
              {brands.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.name}
                </option>
              ))}
            </select>
            <button className="rounded border px-3 py-2" type="submit">
              Lọc
            </button>
          </div>
        </form>

        {can('page.tag.manage') && (
          <section
            className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border bg-white p-3 text-sm"
            aria-label="Gắn nhãn hàng loạt"
          >
            <span>Đã chọn {selectedPageIds.length} Page</span>
            <select
              className="rounded border p-2"
              aria-label="Nhãn áp dụng hàng loạt"
              value={bulkTagId}
              onChange={(event) => setBulkTagId(event.target.value)}
            >
              <option value="">Chọn nhãn</option>
              {tags.map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="rounded border px-3 py-2 disabled:opacity-50"
              disabled={busy || !selectedPageIds.length || !bulkTagId}
              onClick={() => void addTagToSelected()}
            >
              Gắn nhãn cho Page đã chọn
            </button>
            {bulkProgress && (
              <span role="status" className="text-slate-600">
                {bulkProgress}
              </span>
            )}
          </section>
        )}

        <div className="mt-6 overflow-auto rounded-xl border bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left">
              <tr>
                {can('page.tag.manage') && (
                  <th className="p-3">
                    <input
                      aria-label="Chọn tất cả Page"
                      type="checkbox"
                      checked={pages.length > 0 && selectedPageIds.length === pages.length}
                      onChange={(event) =>
                        setSelectedPageIds(event.target.checked ? pages.map((page) => page.id) : [])
                      }
                    />
                  </th>
                )}
                <th className="p-3">Page</th>
                <th className="p-3">Brand</th>
                <th className="p-3">Nhóm / nhãn</th>
                <th className="p-3">Capabilities</th>
                <th className="p-3">Trạng thái</th>
                <th className="p-3">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {pages.map((page) => (
                <tr className="border-t align-top" key={page.id}>
                  {can('page.tag.manage') && (
                    <td className="p-3">
                      <input
                        type="checkbox"
                        aria-label={`Chọn ${page.name}`}
                        checked={selectedPageIds.includes(page.id)}
                        onChange={() => toggleId(setSelectedPageIds, selectedPageIds, page.id)}
                      />
                    </td>
                  )}
                  <td className="p-3">
                    <button
                      className="text-left font-medium underline"
                      type="button"
                      onClick={() => setPageId(page.id)}
                    >
                      {page.name}
                    </button>
                    <div className="mt-1 text-xs text-slate-500">{page.provider_page_id}</div>
                  </td>
                  <td className="p-3">
                    <select
                      className="max-w-48 rounded border p-1"
                      value={page.brand_id ?? ''}
                      disabled={busy}
                      onChange={(event) => void updateBrand(page, event.target.value)}
                    >
                      <option value="">Chưa gắn brand</option>
                      {brands.map((brand) => (
                        <option key={brand.id} value={brand.id}>
                          {brand.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="p-3 text-xs">
                    <div>Nhóm: {page.groups.map((group) => group.name).join(', ') || '—'}</div>
                    <div className="mt-1">Nhãn: {page.tags.map((tag) => tag.name).join(', ') || '—'}</div>
                  </td>
                  <td className="p-3 text-xs">
                    <div>publish: {page.capabilities?.canPublish ? 'có' : 'không'}</div>
                    <div>insights: {page.capabilities?.canReadInsights ? 'có' : 'không'}</div>
                    <div>engagement: {page.capabilities?.canManageEngagement ? 'có' : 'không'}</div>
                    {page.capability_checked_at && (
                      <div className="mt-1 text-slate-400">
                        {new Date(page.capability_checked_at).toLocaleString()}
                      </div>
                    )}
                  </td>
                  <td className="p-3">{page.status}</td>
                  <td className="p-3">
                    <button
                      className="rounded border px-2 py-1 text-xs disabled:opacity-50"
                      type="button"
                      disabled={busy}
                      onClick={() => void recheck(page)}
                    >
                      Recheck quyền
                    </button>
                  </td>
                </tr>
              ))}
              {pages.length === 0 && (
                <tr>
                  <td className="p-6 text-center text-slate-500" colSpan={can('page.tag.manage') ? 7 : 6}>
                    Không có Page phù hợp bộ lọc.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-6 grid gap-6 xl:grid-cols-2">
          <section className="rounded-xl border bg-white p-4">
            <h2 className="font-medium">Nhóm Page</h2>
            <form className="mt-3 flex gap-2" onSubmit={createGroup}>
              <input
                className="min-w-0 flex-1 rounded border p-2"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="Tên nhóm mới"
              />
              <button className="rounded border px-3 py-2" type="submit" disabled={busy}>
                Tạo nhóm
              </button>
            </form>
            <div className="mt-3 flex flex-wrap gap-2">
              {groups.map((group) => (
                <span className="rounded border px-2 py-1 text-sm" key={group.id}>
                  <button
                    type="button"
                    onClick={() => setGroupId(group.id)}
                    className={groupId === group.id ? 'font-bold' : ''}
                  >
                    {group.name}
                  </button>{' '}
                  <button className="text-red-600" type="button" onClick={() => void deleteGroup(group.id)}>
                    ×
                  </button>
                </span>
              ))}
            </div>
            {groupId && (
              <div className="mt-4">
                <p className="text-sm font-medium">Page trong nhóm</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {pages.map((page) => (
                    <label className="flex items-center gap-2 text-sm" key={page.id}>
                      <input
                        type="checkbox"
                        checked={groupMemberIds.includes(page.id)}
                        onChange={() => toggleId(setGroupMemberIds, groupMemberIds, page.id)}
                      />
                      {page.name}
                    </label>
                  ))}
                </div>
                <button
                  className="mt-3 rounded border px-3 py-2 text-sm"
                  type="button"
                  disabled={busy}
                  onClick={() => void saveGroupMembers()}
                >
                  Lưu thành viên nhóm
                </button>
              </div>
            )}
          </section>

          <section className="rounded-xl border bg-white p-4">
            <h2 className="font-medium">Nhãn Page</h2>
            <form className="mt-3 flex gap-2" onSubmit={createTag}>
              <input
                className="min-w-0 flex-1 rounded border p-2"
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="Tên nhãn mới"
              />
              <button className="rounded border px-3 py-2" type="submit" disabled={busy}>
                Tạo nhãn
              </button>
            </form>
            <div className="mt-3 flex flex-wrap gap-2">
              {tags.map((tag) => (
                <span className="rounded border px-2 py-1 text-sm" key={tag.id}>
                  {tag.name}{' '}
                  <button className="text-red-600" type="button" onClick={() => void deleteTag(tag.id)}>
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-4">
              <select
                className="w-full rounded border p-2"
                value={pageId}
                onChange={(e) => setPageId(e.target.value)}
              >
                {pages.map((page) => (
                  <option value={page.id} key={page.id}>
                    {page.name}
                  </option>
                ))}
              </select>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {tags.map((tag) => (
                  <label className="flex items-center gap-2 text-sm" key={tag.id}>
                    <input
                      type="checkbox"
                      checked={pageTagIds.includes(tag.id)}
                      onChange={() => toggleId(setPageTagIds, pageTagIds, tag.id)}
                    />
                    {tag.name}
                  </label>
                ))}
              </div>
              <button
                className="mt-3 rounded border px-3 py-2 text-sm"
                type="button"
                disabled={!pageId || busy}
                onClick={() => void savePageTags()}
              >
                Lưu nhãn cho Page
              </button>
            </div>
          </section>
        </div>

        <section className="mt-6 rounded-xl border bg-white p-4">
          <h2 className="font-medium">Page grants</h2>
          <p className="mt-1 text-xs text-slate-500">Dành cho Admin quản lý quyền theo membership.</p>
          <form className="mt-3 space-y-3" onSubmit={saveGrants}>
            <select
              className="w-full rounded border p-2"
              value={pageId}
              onChange={(e) => setPageId(e.target.value)}
            >
              {pages.map((page) => (
                <option value={page.id} key={page.id}>
                  {page.name}
                </option>
              ))}
            </select>
            <textarea
              className="min-h-52 w-full rounded border p-2 font-mono text-xs"
              value={grantsJson}
              onChange={(e) => setGrantsJson(e.target.value)}
            />
            <button className="rounded border px-3 py-2" type="submit" disabled={!pageId || busy}>
              Lưu toàn bộ grants
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}

export default PagesScreen;
