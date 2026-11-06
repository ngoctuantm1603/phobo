import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ConfirmDialog, ErrorState, PageHeader, Skeleton } from '../../components/ui';

interface Organization {
  id: string;
  name: string;
  slug: string;
  timezone: string;
}
interface Brand {
  id: string;
  name: string;
  slug: string;
  color?: string | null;
}
interface Member {
  id: string;
  email: string;
  displayName: string;
  role: string;
  disabledAt: string | null;
  acceptedAt: string | null;
}
interface MemberPage {
  data: Member[];
  next_cursor?: string | null;
}
const roles = ['owner', 'admin', 'manager', 'editor', 'operator', 'viewer'];

function errorText(error: unknown): string {
  if (error instanceof ApiError && (error.code === 'BRAND_IN_USE' || error.status === 409))
    return 'Không thể xóa Brand đang được Page, nội dung hoặc chiến dịch sử dụng.';
  return error instanceof Error ? error.message : 'Yêu cầu thất bại. Vui lòng thử lại.';
}

export default function OrgScreen() {
  const { can, me, refresh } = useAuth();
  const [org, setOrg] = useState<Organization | null>(null);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('Asia/Ho_Chi_Minh');
  const [brandName, setBrandName] = useState('');
  const [brandSlug, setBrandSlug] = useState('');
  const [editBrand, setEditBrand] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('viewer');
  const [acceptUrl, setAcceptUrl] = useState('');
  const [deleteBrand, setDeleteBrand] = useState<Brand | null>(null);
  const [disableMember, setDisableMember] = useState<Member | null>(null);

  const reload = useCallback(async () => {
    setError('');
    try {
      const [organization, brandList, memberList] = await Promise.all([
        api<Organization>('/org'),
        api<Brand[]>('/org/brands'),
        can('member.view') ? api<MemberPage>('/org/members') : Promise.resolve({ data: [] }),
      ]);
      setOrg(organization);
      setName(organization.name);
      setTimezone(organization.timezone);
      setBrands(brandList);
      setMembers(memberList.data);
      setCursor('next_cursor' in memberList ? (memberList.next_cursor ?? null) : null);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }, [can]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function perform(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
      setNotice(success);
      await reload();
      await refresh();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  function saveOrganization(event: FormEvent) {
    event.preventDefault();
    if (!can('org.manage')) return;
    void perform(
      () =>
        api('/org', {
          method: 'PATCH',
          body: JSON.stringify({ name: name.trim(), timezone: timezone.trim() }),
        }),
      'Đã cập nhật tổ chức.',
    );
  }

  function saveBrand(event: FormEvent) {
    event.preventDefault();
    if (!can('org.manage')) return;
    const url = editBrand ? '/org/brands/' + encodeURIComponent(editBrand) : '/org/brands';
    void perform(
      () =>
        api(url, {
          method: editBrand ? 'PATCH' : 'POST',
          body: JSON.stringify({ name: brandName.trim(), slug: brandSlug.trim() }),
        }),
      'Đã lưu Brand.',
    );
    setEditBrand(null);
    setBrandName('');
    setBrandSlug('');
  }

  function invite(event: FormEvent) {
    event.preventDefault();
    if (!can('member.invite')) return;
    setBusy(true);
    setError('');
    void api<{ acceptUrl?: string; accept_url?: string }>('/org/invitations', {
      method: 'POST',
      body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
    })
      .then((value) => {
        setAcceptUrl(value.acceptUrl ?? value.accept_url ?? '');
        setNotice('Đã tạo lời mời.');
        setInviteEmail('');
      })
      .catch((caught: unknown) => setError(errorText(caught)))
      .finally(() => setBusy(false));
  }

  async function loadMoreMembers() {
    if (!cursor) return;
    setBusy(true);
    try {
      const next = await api<MemberPage>('/org/members?cursor=' + encodeURIComponent(cursor));
      setMembers((current) => [...current, ...next.data]);
      setCursor(next.next_cursor ?? null);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-5 lg:p-8">
      <PageHeader title="Thành viên & Brand" description={me?.organization?.name ?? 'Quản lý tổ chức'} />
      {error && <ErrorState message={error} retry={() => void reload()} />}
      {notice && (
        <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
          {notice}
        </p>
      )}
      {loading ? (
        <Skeleton />
      ) : (
        <>
          <section className="rounded-xl border bg-white p-5">
            <h2 className="font-semibold">Thông tin tổ chức</h2>
            <p className="mt-1 text-sm text-slate-500">Mã tổ chức: {org?.slug}</p>
            <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={saveOrganization}>
              <label className="text-sm">
                Tên tổ chức
                <input
                  className="mt-1 w-full rounded border p-2"
                  required
                  maxLength={160}
                  value={name}
                  disabled={!can('org.manage')}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="text-sm">
                Múi giờ
                <input
                  className="mt-1 w-full rounded border p-2"
                  required
                  maxLength={100}
                  value={timezone}
                  disabled={!can('org.manage')}
                  onChange={(event) => setTimezone(event.target.value)}
                />
              </label>
              {can('org.manage') && (
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded bg-slate-900 px-4 py-2 text-sm text-white sm:col-span-2"
                >
                  Lưu tổ chức
                </button>
              )}
            </form>
          </section>
          <section className="rounded-xl border bg-white p-5">
            <h2 className="font-semibold">Brands</h2>
            {can('org.manage') && (
              <form className="mt-3 flex flex-wrap gap-2" onSubmit={saveBrand}>
                <input
                  aria-label="Tên Brand"
                  className="min-w-40 flex-1 rounded border p-2 text-sm"
                  placeholder="Tên Brand"
                  required
                  value={brandName}
                  onChange={(event) => setBrandName(event.target.value)}
                />
                <input
                  aria-label="Slug Brand"
                  className="min-w-40 flex-1 rounded border p-2 text-sm"
                  placeholder="Slug (chữ thường, số, dấu -)"
                  required
                  pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                  value={brandSlug}
                  onChange={(event) => setBrandSlug(event.target.value)}
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded bg-slate-900 px-4 py-2 text-sm text-white"
                >
                  {editBrand ? 'Lưu sửa' : 'Tạo Brand'}
                </button>
                {editBrand && (
                  <button
                    type="button"
                    className="rounded border px-3 py-2 text-sm"
                    onClick={() => {
                      setEditBrand(null);
                      setBrandName('');
                      setBrandSlug('');
                    }}
                  >
                    Hủy sửa
                  </button>
                )}
              </form>
            )}
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b">
                    <th className="p-2">Tên</th>
                    <th className="p-2">Slug</th>
                    <th className="p-2">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {brands.map((brand) => (
                    <tr className="border-b" key={brand.id}>
                      <td className="p-2">{brand.name}</td>
                      <td className="p-2 font-mono text-xs">{brand.slug}</td>
                      <td className="p-2">
                        {can('org.manage') && (
                          <div className="flex gap-3">
                            <button
                              type="button"
                              className="underline"
                              onClick={() => {
                                setEditBrand(brand.id);
                                setBrandName(brand.name);
                                setBrandSlug(brand.slug);
                              }}
                            >
                              Sửa
                            </button>
                            <button
                              type="button"
                              className="text-red-700 underline"
                              onClick={() => setDeleteBrand(brand)}
                            >
                              Xóa
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!brands.length && <p className="p-3 text-sm text-slate-500">Chưa có Brand.</p>}
            </div>
          </section>
          {can('member.view') && (
            <section className="rounded-xl border bg-white p-5">
              <h2 className="font-semibold">Thành viên</h2>
              {can('member.invite') && (
                <form className="mt-3 flex flex-wrap gap-2" onSubmit={invite}>
                  <input
                    className="min-w-48 flex-1 rounded border p-2 text-sm"
                    type="email"
                    aria-label="Email mời"
                    placeholder="Email cần mời"
                    required
                    value={inviteEmail}
                    onChange={(event) => setInviteEmail(event.target.value)}
                  />
                  <select
                    className="rounded border p-2 text-sm"
                    aria-label="Vai trò lời mời"
                    value={inviteRole}
                    onChange={(event) => setInviteRole(event.target.value)}
                  >
                    {roles.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded bg-slate-900 px-4 py-2 text-sm text-white"
                  >
                    Mời thành viên
                  </button>
                </form>
              )}
              {acceptUrl && (
                <p className="mt-2 break-all text-sm">
                  Liên kết mời:{' '}
                  <a className="underline" href={acceptUrl}>
                    {acceptUrl}
                  </a>
                </p>
              )}
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b">
                      <th className="p-2">Thành viên</th>
                      <th className="p-2">Email</th>
                      <th className="p-2">Vai trò</th>
                      <th className="p-2">Trạng thái</th>
                      <th className="p-2">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {members.map((member) => (
                      <tr key={member.id} className="border-b">
                        <td className="p-2">{member.displayName}</td>
                        <td className="p-2 font-mono text-xs">{member.email}</td>
                        <td className="p-2">
                          {can('org.manage') ? (
                            <select
                              disabled={busy}
                              aria-label={'Vai trò của ' + member.displayName}
                              className="rounded border p-1"
                              value={member.role}
                              onChange={(event) =>
                                void perform(
                                  () =>
                                    api('/org/members/' + encodeURIComponent(member.id), {
                                      method: 'PATCH',
                                      body: JSON.stringify({ role: event.target.value }),
                                    }),
                                  'Đã đổi vai trò.',
                                )
                              }
                            >
                              {roles.map((role) => (
                                <option value={role} key={role}>
                                  {role}
                                </option>
                              ))}
                            </select>
                          ) : (
                            member.role
                          )}
                        </td>
                        <td className="p-2">{member.disabledAt ? 'Đã vô hiệu' : 'Hoạt động'}</td>
                        <td className="p-2">
                          {can('member.disable') && (
                            <button
                              type="button"
                              className="underline"
                              disabled={busy}
                              onClick={() => setDisableMember(member)}
                            >
                              {member.disabledAt ? 'Kích hoạt' : 'Vô hiệu hóa'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!members.length && <p className="p-3 text-sm text-slate-500">Chưa có thành viên.</p>}
              </div>
              {cursor && (
                <button
                  type="button"
                  disabled={busy}
                  className="mt-3 rounded border px-3 py-2 text-sm"
                  onClick={() => void loadMoreMembers()}
                >
                  Tải thêm thành viên
                </button>
              )}
            </section>
          )}
        </>
      )}
      <ConfirmDialog
        open={Boolean(deleteBrand)}
        title="Xóa Brand?"
        message={'Xóa ' + (deleteBrand?.name ?? '') + '? Brand đang được sử dụng sẽ không thể xóa.'}
        onCancel={() => setDeleteBrand(null)}
        onConfirm={() => {
          if (deleteBrand)
            void perform(
              () => api('/org/brands/' + encodeURIComponent(deleteBrand.id), { method: 'DELETE' }),
              'Đã xóa Brand.',
            );
          setDeleteBrand(null);
        }}
      />
      <ConfirmDialog
        open={Boolean(disableMember)}
        title="Cập nhật trạng thái thành viên?"
        message={
          (disableMember?.disabledAt ? 'Kích hoạt lại ' : 'Vô hiệu hóa ') +
          (disableMember?.displayName ?? '') +
          '?'
        }
        onCancel={() => setDisableMember(null)}
        onConfirm={() => {
          if (disableMember)
            void perform(
              () =>
                api('/org/members/' + encodeURIComponent(disableMember.id), {
                  method: 'PATCH',
                  body: JSON.stringify({ disabled: !disableMember.disabledAt }),
                }),
              'Đã cập nhật thành viên.',
            );
          setDisableMember(null);
        }}
      />
    </main>
  );
}
