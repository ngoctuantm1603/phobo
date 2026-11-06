import { apiFetch } from '../../lib/api';
import { useEffect, useState, type FormEvent } from 'react';
import { requireCsrf } from '../meta/MetaConnectionsScreen';
import { useAuth } from '../../lib/auth';
import { formatDateTime } from '../../lib/format';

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

export function PageCapabilityBadges({ capabilities }: { capabilities: PageCapabilities }) {
  const rows = [
    ['Đăng bài', Boolean(capabilities?.canPublish)],
    ['Insights', Boolean(capabilities?.canReadInsights)],
    ['Tương tác', Boolean(capabilities?.canManageEngagement)],
  ] as const;
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Capabilities Page">
      {rows.map(([label, enabled]) => (
        <span
          key={label}
          className={`rounded-full border px-2 py-0.5 text-xs ${
            enabled
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-slate-200 bg-slate-50 text-slate-500'
          }`}
        >
          {label}: {enabled ? 'Có' : 'Không'}
        </span>
      ))}
    </div>
  );
}

export function addUniqueIds(existing: string[], added: string[]): string[] {
  return [...new Set([...existing, ...added])];
}

interface MemberRow {
  id: string;
  displayName: string;
  email: string;
  role: string;
  disabledAt: string | null;
  acceptedAt: string | null;
}

const grantPermissions = ['view', 'publish', 'approve', 'analytics'] as const;

export function PagesScreen() {
  const { can } = useAuth();
  const [pages, setPages] = useState<PageRow[]>([]);
  const [groups, setGroups] = useState<PageGroupRow[]>([]);
  const [tags, setTags] = useState<PageTagRow[]>([]);
  const [brands, setBrands] = useState<BrandRow[]>([]);
  const [pageId, setPageId] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [groupId, setGroupId] = useState('');
  const [groupMemberIds, setGroupMemberIds] = useState<string[]>([]);
  const [pageTagIds, setPageTagIds] = useState<string[]>([]);
  const [grants, setGrants] = useState<GrantRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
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
  const [bulkGroupId, setBulkGroupId] = useState('');
  const [bulkProgress, setBulkProgress] = useState('');

  useEffect(() => {
    void Promise.all([loadPages(), loadOrganizationLists()]);
  }, []);

  useEffect(() => {
    const page = pages.find((row) => row.id === pageId);
    setPageTagIds(page?.tags.map((tag) => tag.id) ?? []);
    if (!pageId) return;
    if (!can('page.grant.manage')) return;
    void apiFetch(`/api/v1/pages/${encodeURIComponent(pageId)}/grants`, { credentials: 'include' }).then(
      async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { data: GrantRow[] };
        setGrants(body.data.map(({ membership_id, permissions }) => ({ membership_id, permissions })));
      },
    );
  }, [pageId, pages, can]);

  useEffect(() => {
    if (!can('page.grant.manage') || !can('member.view')) return;
    void apiFetch('/api/v1/org/members?limit=200').then(async (response) => {
      if (!response.ok) return;
      const body = (await response.json()) as { data?: MemberRow[] };
      setMembers((body.data ?? []).filter((row) => !row.disabledAt && row.acceptedAt));
    });
  }, [can]);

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
        const ids = addUniqueIds(
          page.tags.map((tag) => tag.id),
          [bulkTagId],
        );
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

  async function addGroupToSelected() {
    if (!bulkGroupId || !selectedPageIds.length || !can('page.group.manage')) return;
    setBulkProgress(`Đang gán ${selectedPageIds.length} Page vào nhóm…`);
    try {
      // PUT replaces the complete group membership, not only the currently filtered table.
      // Fetch all existing members first so bulk addition cannot silently remove hidden pages.
      const existing: string[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ group_id: bulkGroupId, limit: '200' });
        if (cursor) query.set('cursor', cursor);
        const response = await apiFetch(`/api/v1/pages?${query.toString()}`);
        if (!response.ok) throw new Error('Không tải đủ thành viên nhóm hiện tại. Chưa thay đổi dữ liệu.');
        const page = (await response.json()) as { data?: PageRow[]; next_cursor?: string | null };
        existing.push(...(page.data ?? []).map((item) => item.id));
        cursor = page.next_cursor ?? null;
      } while (cursor);
      const pageIds = addUniqueIds(existing, selectedPageIds);
      if (
        await mutate(
          `/api/v1/page-groups/${encodeURIComponent(bulkGroupId)}/members`,
          { method: 'PUT', body: JSON.stringify({ page_ids: pageIds }) },
          `Đã gán nhóm cho ${selectedPageIds.length} Page.`,
        )
      ) {
        setBulkProgress(`${selectedPageIds.length}/${selectedPageIds.length} Page`);
        setSelectedPageIds([]);
        await loadPages();
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không thể gán nhóm.');
      setBulkProgress('');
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
    if (!can('page.grant.manage')) return;
    await mutate(
      `/api/v1/pages/${encodeURIComponent(pageId)}/grants`,
      { method: 'PUT', body: JSON.stringify({ grants: grants.filter((grant) => grant.permissions.length) }) },
      'Đã cập nhật quyền Page.',
    );
  }

  function toggleGrant(memberId: string, permission: string) {
    setGrants((current) => {
      const existing = current.find((grant) => grant.membership_id === memberId);
      const permissions = existing?.permissions ?? [];
      const next = permissions.includes(permission)
        ? permissions.filter((value) => value !== permission)
        : [...permissions, permission];
      return [
        ...current.filter((grant) => grant.membership_id !== memberId),
        { membership_id: memberId, permissions: next },
      ];
    });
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

        {(can('page.tag.manage') || can('page.group.manage')) && (
          <section
            className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border bg-white p-3 text-sm"
            aria-label="Gắn nhãn hàng loạt"
          >
            <span>Đã chọn {selectedPageIds.length} Page</span>
            {can('page.tag.manage') && (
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
            )}
            {can('page.tag.manage') && (
              <button
                type="button"
                className="rounded border px-3 py-2 disabled:opacity-50"
                disabled={busy || !selectedPageIds.length || !bulkTagId}
                onClick={() => void addTagToSelected()}
              >
                Gắn nhãn cho Page đã chọn
              </button>
            )}
            {can('page.group.manage') && (
              <>
                <select
                  aria-label="Nhóm áp dụng hàng loạt"
                  className="rounded border p-2"
                  value={bulkGroupId}
                  onChange={(event) => setBulkGroupId(event.target.value)}
                >
                  <option value="">Chọn nhóm</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="rounded border px-3 py-2 disabled:opacity-50"
                  disabled={busy || !selectedPageIds.length || !bulkGroupId}
                  onClick={() => void addGroupToSelected()}
                >
                  Gán nhóm cho Page đã chọn
                </button>
              </>
            )}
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
                {(can('page.tag.manage') || can('page.group.manage')) && (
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
                  {(can('page.tag.manage') || can('page.group.manage')) && (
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
                      onClick={() => {
                        setPageId(page.id);
                        setDetailsOpen(true);
                      }}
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
                    <PageCapabilityBadges capabilities={page.capabilities ?? {}} />
                    {page.capability_checked_at && (
                      <div className="mt-1 text-slate-400">{formatDateTime(page.capability_checked_at)}</div>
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
                  <td
                    className="p-6 text-center text-slate-500"
                    colSpan={can('page.tag.manage') || can('page.group.manage') ? 7 : 6}
                  >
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

        {detailsOpen && (
          <div
            className="fixed inset-0 z-40 flex justify-end bg-black/40"
            role="presentation"
            onClick={() => setDetailsOpen(false)}
          >
            <section
              className="h-full w-full max-w-2xl overflow-y-auto bg-white p-5 shadow-xl"
              role="dialog"
              aria-modal="true"
              aria-label="Chi tiết Page"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <h2 className="font-medium">
                  Chi tiết Page — {pages.find((page) => page.id === pageId)?.name}
                </h2>
                <button
                  type="button"
                  aria-label="Đóng chi tiết Page"
                  className="rounded border px-3 py-1"
                  onClick={() => setDetailsOpen(false)}
                >
                  Đóng
                </button>
              </div>
              <div className="mt-3">
                <PageCapabilityBadges
                  capabilities={pages.find((page) => page.id === pageId)?.capabilities ?? {}}
                />
              </div>
              <div className="mt-3 flex gap-3">
                {pages.find((page) => page.id === pageId) && (
                  <button
                    type="button"
                    className="rounded border px-3 py-2 text-sm"
                    onClick={() => void recheck(pages.find((page) => page.id === pageId)!)}
                  >
                    Recheck quyền
                  </button>
                )}
                <a href={exportUrl()} className="rounded border px-3 py-2 text-sm">
                  Xuất CSV Pages
                </a>
              </div>
              {can('page.grant.manage') && (
                <>
                  <h3 className="mt-6 font-medium">Quyền thành viên</h3>
                  <p className="mt-1 text-xs text-slate-500">
                    Chọn Page và đánh dấu quyền theo từng thành viên.
                  </p>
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
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr>
                            <th className="p-2">Thành viên</th>
                            {grantPermissions.map((permission) => (
                              <th key={permission} className="p-2">
                                {permission}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {members.map((member) => (
                            <tr key={member.id} className="border-t">
                              <td className="p-2">
                                {member.displayName}{' '}
                                <span className="text-xs text-slate-500">
                                  ({member.email}, {member.role})
                                </span>
                              </td>
                              {grantPermissions.map((permission) => (
                                <td className="p-2" key={permission}>
                                  <input
                                    type="checkbox"
                                    aria-label={`${member.displayName} ${permission}`}
                                    checked={Boolean(
                                      grants
                                        .find((grant) => grant.membership_id === member.id)
                                        ?.permissions.includes(permission),
                                    )}
                                    onChange={() => toggleGrant(member.id, permission)}
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {!members.length && (
                        <p className="p-3 text-sm text-slate-500">Không có thành viên hoạt động.</p>
                      )}
                    </div>
                    <button className="rounded border px-3 py-2" type="submit" disabled={!pageId || busy}>
                      Lưu toàn bộ grants
                    </button>
                  </form>
                </>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  );
}

export default PagesScreen;
