import { useEffect, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';

interface Health {
  status: 'ok' | 'degraded' | 'down';
  db: { ok: boolean; latencyMs: number };
  redis: { ok: boolean | null; latencyMs: number };
  worker: {
    instances: Array<{ workerId: string; lastSeenAt: string; version: string; ageSec: number }>;
    missing: boolean;
  };
  outbox: { pending: number; oldestPendingAgeSec: number | null; claimedStale: number };
  deliveries: { pending: number; failed: number };
  disk: { mediaPath: string; freeBytes: number; freePct: number };
  version: string;
  time: string;
}

export default function App() {
  if (window.location.pathname === '/pages') return <PagesScreen />;
  if (window.location.pathname === '/audit') return <AuditScreen />;
  if (window.location.pathname === '/admin') return <AdminScreen />;
  if (window.location.pathname === '/notifications') return <NotificationsScreen />;
  if (window.location.pathname === '/meta/connections') return <MetaConnectionsScreen />;
  if (window.location.pathname === '/media') return <MediaScreen />;
  const inviteToken = window.location.pathname.startsWith('/invite/')
    ? window.location.pathname.slice('/invite/'.length)
    : null;
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('owner@tdh.local');
  const [password, setPassword] = useState('');
  const [csrf, setCsrf] = useState<string | null>(null);
  const [me, setMe] = useState<unknown>(null);
  const [org, setOrg] = useState<unknown>(null);
  const [members, setMembers] = useState<unknown>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [acceptUrl, setAcceptUrl] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');

  useEffect(() => {
    if (!me) return;
    fetch('/api/v1/admin/health')
      .then((r) => r.json() as Promise<Health>)
      .then(setHealth)
      .catch((e: Error) => setError(e.message));
  }, [me]);

  async function login(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const r = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });
    const body = (await r.json()) as { csrfToken?: string; error?: { message?: string } };
    if (!r.ok) return setError(body.error?.message ?? 'Đăng nhập thất bại');
    setCsrf(body.csrfToken ?? null);
    await loadMe();
  }

  async function loadMe() {
    const r = await fetch('/api/v1/auth/me', { credentials: 'include' });
    if (r.ok) setMe(await r.json());
    else setMe(null);
  }

  async function loadOrg() {
    const [o, m] = await Promise.all([
      fetch('/api/v1/org', { credentials: 'include' }),
      fetch('/api/v1/org/members', { credentials: 'include' }),
    ]);
    if (o.ok) setOrg(await o.json());
    if (m.ok) setMembers(await m.json());
  }

  async function createInvitation(e: FormEvent) {
    e.preventDefault();
    if (!csrf) return;
    const r = await fetch('/api/v1/org/invitations', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ email: inviteEmail, role: 'viewer' }),
    });
    const body = (await r.json()) as { acceptUrl?: string; error?: { message?: string } };
    if (!r.ok) return setError(body.error?.message ?? 'Không tạo được invitation');
    setAcceptUrl(body.acceptUrl ?? null);
  }

  async function acceptInvitation(e: FormEvent) {
    e.preventDefault();
    if (!inviteToken) return;
    const r = await fetch(`/api/v1/invitations/${encodeURIComponent(inviteToken)}/accept`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayName, password }),
    });
    const body = (await r.json()) as { csrfToken?: string; error?: { message?: string } };
    if (!r.ok) return setError(body.error?.message ?? 'Không nhận được invitation');
    setCsrf(body.csrfToken ?? null);
    window.history.replaceState({}, '', '/org');
    await loadMe();
    await loadOrg();
  }

  async function logout() {
    if (!csrf) return;
    await fetch('/api/v1/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf-token': csrf },
    });
    setCsrf(null);
    setMe(null);
  }

  if (inviteToken) {
    return (
      <main className="min-h-screen bg-slate-50 text-slate-900 p-8">
        <h1 className="text-2xl font-semibold">Nhận lời mời PhoBo</h1>
        {error && <p className="text-red-600 mt-2">{error}</p>}
        <form className="mt-6 max-w-md space-y-3" onSubmit={acceptInvitation}>
          <input
            className="w-full border rounded p-2"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Tên hiển thị (nếu là người dùng mới)"
          />
          <input
            className="w-full border rounded p-2"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Mật khẩu (>= 10 ký tự nếu là người dùng mới)"
            type="password"
          />
          <button className="border rounded px-3 py-2" type="submit">
            Nhận lời mời
          </button>
        </form>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 p-8">
      <h1 className="text-2xl font-semibold">PhoBo</h1>
      <p className="text-slate-600 mt-1">TDH Phở Bò Manager — khung DB-00</p>
      <section className="mt-6 rounded-lg border bg-white p-4 max-w-md">
        <h2 className="font-medium">API health</h2>
        {error && <p className="text-red-600 mt-2">Không gọi được API: {error}</p>}
        {health ? (
          <ul className="mt-2 text-sm space-y-1">
            <li>
              status:{' '}
              <b className={health.status === 'ok' ? 'text-green-700' : 'text-amber-700'}>{health.status}</b>
            </li>
            <li>
              db: {String(health.db.ok)} ({health.db.latencyMs} ms)
            </li>
            <li>
              redis: {health.redis.ok === null ? 'không cấu hình' : String(health.redis.ok)} (
              {health.redis.latencyMs} ms)
            </li>
            <li>version: {health.version}</li>
          </ul>
        ) : (
          !error && <p className="mt-2 text-sm text-slate-500">Đang kiểm tra…</p>
        )}
      </section>
      <section className="mt-6 rounded-lg border bg-white p-4 max-w-md">
        <h2 className="font-medium">AUTH-01 smoke</h2>
        {!me ? (
          <form className="mt-3 space-y-3" onSubmit={login}>
            <input
              className="w-full border rounded p-2"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email"
            />
            <input
              className="w-full border rounded p-2"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mật khẩu"
              type="password"
            />
            <button className="border rounded px-3 py-2" type="submit">
              Đăng nhập
            </button>
          </form>
        ) : (
          <>
            <pre className="mt-3 text-xs overflow-auto">{JSON.stringify(me, null, 2)}</pre>
            <button className="border rounded px-3 py-2 mt-3 mr-2" type="button" onClick={loadOrg}>
              Tải /org
            </button>
            <button className="border rounded px-3 py-2 mt-3" type="button" onClick={logout}>
              Đăng xuất
            </button>
          </>
        )}
      </section>
      {Boolean(me) && (
        <section className="mt-6 rounded-lg border bg-white p-4 max-w-2xl">
          <h2 className="font-medium">ORG-01 smoke</h2>
          {Boolean(org) && <pre className="mt-2 text-xs overflow-auto">{JSON.stringify(org, null, 2)}</pre>}
          {Boolean(members) && (
            <pre className="mt-2 text-xs overflow-auto">{JSON.stringify(members, null, 2)}</pre>
          )}
          <form className="mt-4 flex gap-2" onSubmit={createInvitation}>
            <input
              className="flex-1 border rounded p-2"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="Email mời"
            />
            <button className="border rounded px-3 py-2" type="submit">
              Tạo invitation viewer
            </button>
          </form>
          {acceptUrl && <p className="mt-2 text-sm break-all">acceptUrl: {acceptUrl}</p>}
        </section>
      )}
    </main>
  );
}

const NOTIFICATION_EVENT_OPTIONS = [
  'worker.heartbeat_missed',
  'worker.heartbeat_restored',
  'worker.job_failed',
  'connection.needs_reconnect',
  'page.capability_changed',
  'media.disk_low',
  'campaign.completed',
  'publication.published',
  'publication.failed',
  'publication.needs_review',
] as const;

interface NotificationChannelView {
  id: string;
  kind: string;
  chatIdMasked: string;
  events: string[];
  enabled: boolean;
  updatedAt: string;
}

interface NotificationLogView {
  id: string;
  eventId: string;
  dedupKey: string;
  sentAt: string | null;
  error: string | null;
  createdAt: string;
}

function NotificationsScreen() {
  const [channel, setChannel] = useState<NotificationChannelView | null>(null);
  const [logs, setLogs] = useState<NotificationLogView[]>([]);
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadNotifications();
  }, []);

  async function loadNotifications() {
    setMessage(null);
    const [channelResponse, logResponse] = await Promise.all([
      fetch('/api/v1/notifications/channels/telegram', { credentials: 'include' }),
      fetch('/api/v1/notifications/log?limit=50', { credentials: 'include' }),
    ]);
    if (!channelResponse.ok || !logResponse.ok) {
      setMessage(
        channelResponse.status === 401 || logResponse.status === 401
          ? 'Cần đăng nhập trước khi mở trang thông báo.'
          : 'Không tải được cấu hình thông báo. Chức năng này chỉ dành cho Owner/Admin.',
      );
      return;
    }
    const channelBody = (await channelResponse.json()) as { data: NotificationChannelView | null };
    const logBody = (await logResponse.json()) as { data: NotificationLogView[] };
    setChannel(channelBody.data);
    setEvents(channelBody.data?.events ?? []);
    setEnabled(channelBody.data?.enabled ?? true);
    setLogs(logBody.data ?? []);
  }

  async function saveChannel(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const csrf = readCookie('phobo_csrf') ?? '';
      const response = await fetch('/api/v1/notifications/channels/telegram', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({
          ...(botToken.trim() ? { botToken: botToken.trim() } : {}),
          chatId: chatId.trim(),
          events,
          enabled,
        }),
      });
      const body = (await response.json()) as {
        data?: NotificationChannelView;
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(body.error?.message ?? 'Không lưu được cấu hình Telegram.');
        return;
      }
      setChannel(body.data ?? null);
      setBotToken('');
      setChatId('');
      setMessage('Đã lưu kênh Telegram.');
      await loadNotifications();
    } finally {
      setBusy(false);
    }
  }

  async function testChannel() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch('/api/v1/notifications/channels/telegram/test', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-csrf-token': readCookie('phobo_csrf') ?? '' },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      setMessage(response.ok ? 'Đã gửi tin nhắn kiểm tra.' : (body.error?.message ?? 'Gửi thử thất bại.'));
      if (response.ok) await loadNotifications();
    } finally {
      setBusy(false);
    }
  }

  function toggleEvent(event: string) {
    setEvents((current) =>
      current.includes(event) ? current.filter((item) => item !== event) : [...current, event],
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 p-8 text-slate-900">
      <div className="mx-auto max-w-5xl">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold">Thông báo Telegram</h1>
            <p className="mt-1 text-slate-600">Cấu hình sự kiện cảnh báo và xem lịch sử gửi.</p>
          </div>
          <a className="text-sm underline" href="/">
            Về trang chính
          </a>
        </div>
        {message && <p className="mt-4 text-sm">{message}</p>}

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-medium">Kênh Telegram</h2>
              <p className="mt-1 text-xs text-slate-500">
                {channel
                  ? 'Đang cấu hình Chat ID ' +
                    channel.chatIdMasked +
                    '. Token không bao giờ được hiển thị lại.'
                  : 'Chưa có kênh Telegram.'}
              </p>
            </div>
            <button
              className="rounded border px-3 py-2 text-sm"
              type="button"
              disabled={!channel || busy}
              onClick={() => void testChannel()}
            >
              Gửi thử
            </button>
          </div>
          <form className="mt-5 space-y-4" onSubmit={saveChannel}>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-sm">
                Bot token {channel ? '(để trống nếu giữ token cũ)' : ''}
                <input
                  className="mt-1 w-full rounded border p-2"
                  type="password"
                  autoComplete="off"
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                />
              </label>
              <label className="text-sm">
                Chat ID {channel ? '(hiện tại ' + channel.chatIdMasked + '; nhập lại khi lưu)' : ''}
                <input
                  className="mt-1 w-full rounded border p-2"
                  value={chatId}
                  onChange={(e) => setChatId(e.target.value)}
                  placeholder="-100123456789"
                  required
                />
              </label>
            </div>
            <div>
              <div className="text-sm font-medium">Sự kiện nhận thông báo</div>
              <div className="mt-2 grid gap-2 md:grid-cols-2">
                {NOTIFICATION_EVENT_OPTIONS.map((event) => (
                  <label className="flex items-center gap-2 text-sm" key={event}>
                    <input
                      type="checkbox"
                      checked={events.includes(event)}
                      onChange={() => toggleEvent(event)}
                    />
                    <span className="font-mono text-xs">{event}</span>
                  </label>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              Bật kênh Telegram
            </label>
            <button className="rounded border px-3 py-2" type="submit" disabled={busy}>
              Lưu cấu hình
            </button>
          </form>
        </section>

        <section className="mt-6 overflow-auto rounded-xl border bg-white p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">Lịch sử gửi gần nhất</h2>
            <button
              className="rounded border px-3 py-1 text-sm"
              type="button"
              onClick={() => void loadNotifications()}
            >
              Tải lại
            </button>
          </div>
          <table className="mt-3 min-w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="p-2">Thời gian</th>
                <th className="p-2">Event</th>
                <th className="p-2">Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((row) => (
                <tr className="border-b" key={row.id}>
                  <td className="p-2 whitespace-nowrap">{new Date(row.createdAt).toLocaleString()}</td>
                  <td className="p-2 font-mono text-xs">{row.eventId}</td>
                  <td className="p-2">
                    {row.sentAt ? 'Đã gửi' : row.error ? 'Lỗi: ' + row.error : 'Đang xử lý'}
                  </td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td className="p-3 text-slate-500" colSpan={3}>
                    Chưa có lịch sử gửi.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>
    </main>
  );
}

interface MediaRow {
  id: string;
  kind: 'image' | 'video';
  original_name: string;
  mime: string;
  size_bytes: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  status: 'processing' | 'ready' | 'invalid';
  has_thumbnail: boolean;
  created_at: string;
}

interface MediaListResponse {
  data?: MediaRow[];
  next_cursor?: string | null;
  error?: { message?: string };
}

function MediaScreen() {
  const [rows, setRows] = useState<MediaRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    void loadMedia();
  }, []);

  async function loadMedia(cursor?: string) {
    setError(null);
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    try {
      const response = await fetch(`/api/v1/media${query}`, { credentials: 'include' });
      const body = (await response.json()) as MediaListResponse;
      if (!response.ok) {
        setError(
          body.error?.message ??
            (response.status === 401 ? 'Cần đăng nhập trước khi mở kho media.' : 'Không tải được kho media.'),
        );
        return;
      }
      const data = body.data ?? [];
      setRows((current) => (cursor ? [...current, ...data] : data));
      setNextCursor(body.next_cursor ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tải được kho media.');
    }
  }

  async function uploadFiles(files: File[]) {
    if (files.length === 0) return;
    const csrf = readCookie('phobo_csrf');
    if (!csrf) {
      setError('Thiếu CSRF token. Hãy đăng nhập lại rồi thử upload.');
      return;
    }

    setError(null);
    setMessage(null);
    setUploading(files.length);
    let uploaded = 0;
    let deduplicated = 0;
    const failures: string[] = [];

    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      try {
        const response = await fetch('/api/v1/media', {
          method: 'POST',
          credentials: 'include',
          headers: { 'x-csrf-token': csrf },
          body: form,
        });
        const body = (await response.json()) as {
          data?: MediaRow;
          deduplicated?: boolean;
          error?: { message?: string };
        };
        if (!response.ok) {
          failures.push(`${file.name}: ${body.error?.message ?? `Upload lỗi HTTP ${response.status}`}`);
        } else {
          uploaded += 1;
          if (body.deduplicated) deduplicated += 1;
        }
      } catch (caught) {
        failures.push(`${file.name}: ${caught instanceof Error ? caught.message : 'Upload thất bại'}`);
      } finally {
        setUploading((current) => Math.max(0, current - 1));
      }
    }

    if (uploaded > 0) {
      const duplicateNote = deduplicated > 0 ? ` (${deduplicated} file đã có sẵn)` : '';
      setMessage(`Đã xử lý ${uploaded}/${files.length} file${duplicateNote}.`);
      await loadMedia();
    }
    if (failures.length > 0) setError(failures.join(' · '));
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    void uploadFiles(files);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragActive(true);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    void uploadFiles(Array.from(event.dataTransfer.files));
  }

  async function deleteMedia(row: MediaRow) {
    if (!window.confirm(`Xóa ${row.original_name}?`)) return;
    const csrf = readCookie('phobo_csrf');
    if (!csrf) {
      setError('Thiếu CSRF token. Hãy đăng nhập lại rồi thử xóa.');
      return;
    }

    setDeletingId(row.id);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/v1/media/${encodeURIComponent(row.id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-csrf-token': csrf },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(body.error?.message ?? 'Không xóa được media.');
        return;
      }
      setRows((current) => current.filter((item) => item.id !== row.id));
      setMessage(`Đã xóa ${row.original_name}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không xóa được media.');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Kho media</h1>
            <p className="mt-1 text-sm text-slate-600">
              Ảnh JPG/PNG/WebP/GIF tối đa 15 MB; video MP4/MOV tối đa 1 GB.
            </p>
          </div>
          <a className="text-sm underline" href="/">
            Về trang chính
          </a>
        </div>

        <div
          className={`mt-6 rounded-xl border-2 border-dashed bg-white p-8 text-center transition ${
            dragActive ? 'border-slate-700 bg-slate-100' : 'border-slate-300'
          }`}
          onDragEnter={(event) => {
            event.preventDefault();
            setDragActive(true);
          }}
          onDragOver={onDragOver}
          onDragLeave={(event) => {
            event.preventDefault();
            if (event.currentTarget === event.target) setDragActive(false);
          }}
          onDrop={onDrop}
        >
          <p className="font-medium">Kéo file vào đây để upload</p>
          <p className="mt-1 text-sm text-slate-500">
            Mỗi file được gửi riêng để đúng giới hạn một file/request.
          </p>
          <label className="mt-4 inline-block cursor-pointer rounded-lg border bg-white px-4 py-2 text-sm font-medium hover:bg-slate-50">
            {uploading > 0 ? `Đang upload, còn ${uploading} file` : 'Chọn file'}
            <input
              className="sr-only"
              type="file"
              multiple
              disabled={uploading > 0}
              accept=".jpg,.jpeg,.png,.webp,.gif,.mp4,.mov,image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime"
              onChange={onFileChange}
            />
          </label>
        </div>

        {message && (
          <p className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
            {message}
          </p>
        )}
        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}

        {rows.length === 0 && !error ? (
          <section className="mt-6 rounded-xl border bg-white p-8 text-center text-sm text-slate-500">
            Chưa có media nào trong organization này.
          </section>
        ) : (
          <section className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {rows.map((row) => (
              <article key={row.id} className="overflow-hidden rounded-xl border bg-white shadow-sm">
                <div className="aspect-square bg-slate-100">
                  {row.kind === 'image' && row.has_thumbnail ? (
                    <img
                      className="h-full w-full object-cover"
                      src={`/api/v1/media/${encodeURIComponent(row.id)}/thumbnail`}
                      alt={row.original_name}
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center px-4 text-center text-sm text-slate-500">
                      {row.kind === 'video'
                        ? `VIDEO · ${row.status === 'processing' ? 'đang xử lý' : row.mime}`
                        : row.status === 'invalid'
                          ? 'Ảnh không hợp lệ'
                          : 'Chưa có thumbnail'}
                    </div>
                  )}
                </div>
                <div className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium" title={row.original_name}>
                        {row.original_name}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {formatBytes(Number(row.size_bytes))}
                        {row.width && row.height ? ` · ${row.width}×${row.height}` : ''}
                        {row.duration_ms ? ` · ${formatDuration(row.duration_ms)}` : ''}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-1 text-xs ${mediaStatusClass(row.status)}`}
                    >
                      {row.status}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-slate-400">{new Date(row.created_at).toLocaleString()}</p>
                  <div className="mt-4 flex items-center justify-between gap-3">
                    <a
                      className="text-sm underline"
                      href={`/api/v1/media/${encodeURIComponent(row.id)}/file`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Mở file
                    </a>
                    <button
                      className="rounded border px-3 py-1.5 text-sm text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                      type="button"
                      disabled={deletingId === row.id}
                      onClick={() => void deleteMedia(row)}
                    >
                      {deletingId === row.id ? 'Đang xóa…' : 'Xóa'}
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </section>
        )}

        {nextCursor && (
          <div className="mt-6 text-center">
            <button
              className="rounded-lg border bg-white px-4 py-2 text-sm"
              type="button"
              onClick={() => void loadMedia(nextCursor)}
            >
              Tải thêm
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

function mediaStatusClass(status: MediaRow['status']): string {
  if (status === 'ready') return 'bg-green-100 text-green-800';
  if (status === 'invalid') return 'bg-red-100 text-red-700';
  return 'bg-amber-100 text-amber-800';
}

function formatDuration(value: number): string {
  const totalSeconds = Math.max(0, Math.round(value / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

interface MetaConnectionRow {
  id: string;
  status: string;
  providerUserId?: string;
  provider_user_id?: string;
  grantedScopes?: string[];
  granted_scopes?: string[];
  tokenExpiresAt?: string | null;
  token_expires_at?: string | null;
  lastCheckedAt?: string | null;
  last_checked_at?: string | null;
  lastError?: string | null;
  last_error?: string | null;
  createdAt?: string;
  created_at?: string;
}

interface AvailableMetaPage {
  providerPageId: string;
  name: string;
  category: string | null;
  pictureUrl: string | null;
  tasks: string[];
  imported: boolean;
}

function MetaConnectionsScreen() {
  const connectedId = new URLSearchParams(window.location.search).get('connected');
  const [connections, setConnections] = useState<MetaConnectionRow[]>([]);
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null);
  const [availablePages, setAvailablePages] = useState<AvailableMetaPage[]>([]);
  const [availableCursor, setAvailableCursor] = useState<string | null>(null);
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(
    connectedId ? '�� k?t n?i Meta. B?n c� th? ch?n Page d? import.' : null,
  );
  const [startingOauth, setStartingOauth] = useState(false);
  const [loadingPages, setLoadingPages] = useState(false);
  const [busyConnectionId, setBusyConnectionId] = useState<string | null>(null);

  useEffect(() => {
    void loadConnections();
  }, []);

  async function loadConnections() {
    setError(null);
    try {
      const response = await fetch('/api/v1/meta/connections', { credentials: 'include' });
      const body = (await response.json()) as {
        data?: MetaConnectionRow[];
        error?: { message?: string };
      };
      if (!response.ok) {
        setError(
          body.error?.message ??
            (response.status === 401
              ? 'C?n dang nh?p tru?c khi qu?n l� k?t n?i Meta.'
              : 'Kh�ng t?i du?c danh s�ch k?t n?i Meta.'),
        );
        return;
      }
      setConnections(body.data ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng t?i du?c danh s�ch k?t n?i Meta.');
    }
  }

  async function startOauth() {
    setStartingOauth(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch('/api/v1/meta/connect/start', { credentials: 'include' });
      const body = (await response.json()) as { url?: string; error?: { message?: string } };
      if (!response.ok || !body.url) {
        setError(body.error?.message ?? 'Kh�ng b?t d?u du?c k?t n?i Meta.');
        return;
      }
      window.location.assign(body.url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng b?t d?u du?c k?t n?i Meta.');
    } finally {
      setStartingOauth(false);
    }
  }

  async function loadAvailablePages(connectionId: string, cursor?: string) {
    setLoadingPages(true);
    setError(null);
    if (!cursor) {
      setActiveConnectionId(connectionId);
      setAvailablePages([]);
      setAvailableCursor(null);
      setSelectedPageIds([]);
    }
    try {
      const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const response = await fetch(
        `/api/v1/meta/connections/${encodeURIComponent(connectionId)}/available-pages${suffix}`,
        { credentials: 'include' },
      );
      const body = (await response.json()) as {
        data?: AvailableMetaPage[];
        next_cursor?: string | null;
        error?: { message?: string };
      };
      if (!response.ok) {
        setError(body.error?.message ?? 'Kh�ng t?i du?c danh s�ch Page t? Meta.');
        return;
      }
      const nextRows = body.data ?? [];
      setAvailablePages((current) => (cursor ? mergeAvailablePages(current, nextRows) : nextRows));
      setAvailableCursor(body.next_cursor ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng t?i du?c danh s�ch Page t? Meta.');
    } finally {
      setLoadingPages(false);
    }
  }

  function togglePage(providerPageId: string) {
    setSelectedPageIds((current) =>
      current.includes(providerPageId)
        ? current.filter((pageId) => pageId !== providerPageId)
        : [...current, providerPageId],
    );
  }

  async function importSelectedPages() {
    if (!activeConnectionId || selectedPageIds.length === 0) return;
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusyConnectionId(activeConnectionId);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/v1/meta/connections/${encodeURIComponent(activeConnectionId)}/import-pages`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ page_ids: selectedPageIds }),
        },
      );
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(body.error?.message ?? 'Kh�ng import du?c Page d� ch?n.');
        return;
      }
      const count = selectedPageIds.length;
      setMessage(`�� import ${count} Page.`);
      setSelectedPageIds([]);
      await loadAvailablePages(activeConnectionId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng import du?c Page d� ch?n.');
    } finally {
      setBusyConnectionId(null);
    }
  }

  async function refreshCapabilities(connectionId: string) {
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusyConnectionId(connectionId);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/v1/meta/connections/${encodeURIComponent(connectionId)}/refresh-capabilities`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'x-csrf-token': csrf },
        },
      );
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(body.error?.message ?? 'Kh�ng l�m m?i du?c capabilities.');
        return;
      }
      setMessage('�� l�m m?i capabilities c?a c�c Page trong k?t n?i.');
      await loadConnections();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng l�m m?i du?c capabilities.');
    } finally {
      setBusyConnectionId(null);
    }
  }

  async function revokeConnection(connection: MetaConnectionRow) {
    if (!window.confirm('Thu h?i k?t n?i Meta n�y? C�c Page d� import v?n du?c gi? trong h? th?ng.')) return;
    const csrf = requireCsrf(setError);
    if (!csrf) return;
    setBusyConnectionId(connection.id);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/v1/meta/connections/${encodeURIComponent(connection.id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-csrf-token': csrf },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(body.error?.message ?? 'Kh�ng thu h?i du?c k?t n?i Meta.');
        return;
      }
      if (activeConnectionId === connection.id) {
        setActiveConnectionId(null);
        setAvailablePages([]);
        setAvailableCursor(null);
        setSelectedPageIds([]);
      }
      setMessage('�� thu h?i k?t n?i Meta. D? li?u Page d� import v?n du?c gi? l?i.');
      await loadConnections();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Kh�ng thu h?i du?c k?t n?i Meta.');
    } finally {
      setBusyConnectionId(null);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">K?t n?i Meta</h1>
            <p className="mt-1 text-sm text-slate-600">
              K?t n?i t�i kho?n Meta, ch?n c�c Facebook Page c?n qu?n l� v� l�m m?i quy?n khi c?n.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              className="rounded-lg border bg-white px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
              type="button"
              disabled={startingOauth}
              onClick={() => void startOauth()}
            >
              {startingOauth ? '�ang m? Meta�' : 'K?t n?i Meta'}
            </button>
            <a className="text-sm underline" href="/">
              V? trang ch�nh
            </a>
          </div>
        </div>

        {message && (
          <p className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
            {message}
          </p>
        )}
        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}

        <section className="mt-6 space-y-4">
          {connections.length === 0 && !error ? (
            <div className="rounded-xl border bg-white p-8 text-center text-sm text-slate-500">
              Chua c� k?t n?i Meta n�o.
            </div>
          ) : (
            connections.map((connection) => {
              const providerUserId = connection.providerUserId ?? connection.provider_user_id ?? '�';
              const scopes = connection.grantedScopes ?? connection.granted_scopes ?? [];
              const expiresAt = connection.tokenExpiresAt ?? connection.token_expires_at;
              const lastCheckedAt = connection.lastCheckedAt ?? connection.last_checked_at;
              const lastError = connection.lastError ?? connection.last_error;
              const busy = busyConnectionId === connection.id;
              const active = connection.status === 'active';
              return (
                <article key={connection.id} className="rounded-xl border bg-white p-4 shadow-sm sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-medium">Meta user {providerUserId}</h2>
                        <span
                          className={`rounded-full px-2 py-1 text-xs ${metaConnectionStatusClass(connection.status)}`}
                        >
                          {connection.status}
                        </span>
                      </div>
                      <p className="mt-2 break-all text-xs text-slate-500">ID: {connection.id}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {expiresAt
                          ? `Token h?t h?n: ${new Date(expiresAt).toLocaleString()}`
                          : 'Token kh�ng c� ng�y h?t h?n'}
                        {lastCheckedAt ? ` � ki?m tra: ${new Date(lastCheckedAt).toLocaleString()}` : ''}
                      </p>
                      {scopes.length > 0 && (
                        <p className="mt-2 text-xs text-slate-500">Scopes: {scopes.join(', ')}</p>
                      )}
                      {lastError && <p className="mt-2 text-sm text-red-700">L?i g?n nh?t: {lastError}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        className="rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={!active || busy || loadingPages}
                        onClick={() => void loadAvailablePages(connection.id)}
                      >
                        Ch?n Page
                      </button>
                      <button
                        className="rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={!active || busy}
                        onClick={() => void refreshCapabilities(connection.id)}
                      >
                        {busy ? '�ang x? l��' : 'L�m m?i quy?n'}
                      </button>
                      <button
                        className="rounded border px-3 py-2 text-sm text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        disabled={connection.status === 'revoked' || busy}
                        onClick={() => void revokeConnection(connection)}
                      >
                        Thu h?i
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </section>

        {activeConnectionId && (
          <section className="mt-6 rounded-xl border bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-medium">Page c� th? import</h2>
                <p className="mt-1 text-xs text-slate-500">Ch?n c�c Page chua import r?i th�m v�o PhoBo.</p>
              </div>
              <button
                className="rounded-lg border px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                type="button"
                disabled={selectedPageIds.length === 0 || busyConnectionId === activeConnectionId}
                onClick={() => void importSelectedPages()}
              >
                Import {selectedPageIds.length > 0 ? `${selectedPageIds.length} Page` : 'Page d� ch?n'}
              </button>
            </div>

            {loadingPages && availablePages.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">�ang t?i danh s�ch Page t? Meta�</p>
            ) : availablePages.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Kh�ng c� Page n�o d? hi?n th?.</p>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {availablePages.map((page) => {
                  const checked = page.imported || selectedPageIds.includes(page.providerPageId);
                  return (
                    <label
                      key={page.providerPageId}
                      className={`flex gap-3 rounded-lg border p-3 ${
                        page.imported ? 'bg-slate-50 text-slate-500' : 'cursor-pointer hover:bg-slate-50'
                      }`}
                    >
                      <input
                        className="mt-1"
                        type="checkbox"
                        checked={checked}
                        disabled={page.imported}
                        onChange={() => togglePage(page.providerPageId)}
                      />
                      {page.pictureUrl ? (
                        <img
                          className="h-12 w-12 shrink-0 rounded object-cover"
                          src={page.pictureUrl}
                          alt=""
                        />
                      ) : (
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-slate-100 text-xs">
                          Page
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium" title={page.name}>
                          {page.name}
                        </p>
                        <p className="mt-1 text-xs text-slate-500">{page.category ?? 'Kh�ng c� category'}</p>
                        {page.tasks.length > 0 && (
                          <p className="mt-1 line-clamp-2 text-xs text-slate-400">{page.tasks.join(', ')}</p>
                        )}
                        {page.imported && (
                          <p className="mt-1 text-xs font-medium text-green-700">�� import</p>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            {availableCursor && (
              <div className="mt-4 text-center">
                <button
                  className="rounded border px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                  type="button"
                  disabled={loadingPages}
                  onClick={() => void loadAvailablePages(activeConnectionId, availableCursor)}
                >
                  {loadingPages ? '�ang t?i�' : 'T?i th�m Page'}
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}

function requireCsrf(setError: (message: string) => void): string | null {
  const csrf = readCookie('phobo_csrf');
  if (!csrf) setError('Thi?u CSRF token. H�y dang nh?p l?i r?i th? l?i.');
  return csrf;
}

function mergeAvailablePages(
  current: AvailableMetaPage[],
  incoming: AvailableMetaPage[],
): AvailableMetaPage[] {
  const byId = new Map(current.map((page) => [page.providerPageId, page]));
  for (const page of incoming) byId.set(page.providerPageId, page);
  return [...byId.values()];
}

function metaConnectionStatusClass(status: string): string {
  if (status === 'active') return 'bg-green-100 text-green-800';
  if (status === 'needs_reconnect') return 'bg-amber-100 text-amber-800';
  if (status === 'revoked') return 'bg-slate-200 text-slate-700';
  return 'bg-slate-100 text-slate-700';
}

interface PageRelation {
  id: string;
  name: string;
}

interface PageCapabilities {
  canPublish?: boolean;
  canReadInsights?: boolean;
  canManageEngagement?: boolean;
}

interface PageRow {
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

interface PageGroupRow {
  id: string;
  name: string;
  sortOrder: number;
}

interface PageTagRow {
  id: string;
  name: string;
}

interface BrandRow {
  id: string;
  name: string;
}

interface GrantRow {
  membership_id: string;
  permissions: string[];
}

function PagesScreen() {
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

  useEffect(() => {
    void Promise.all([loadPages(), loadOrganizationLists()]);
  }, []);

  useEffect(() => {
    const page = pages.find((row) => row.id === pageId);
    setPageTagIds(page?.tags.map((tag) => tag.id) ?? []);
    if (!pageId) return;
    void fetch(`/api/v1/pages/${encodeURIComponent(pageId)}/grants`, { credentials: 'include' }).then(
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
      fetch('/api/v1/page-groups', { credentials: 'include' }),
      fetch('/api/v1/page-tags', { credentials: 'include' }),
      fetch('/api/v1/org/brands', { credentials: 'include' }),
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
    const response = await fetch(`/api/v1/pages${query.size ? `?${query.toString()}` : ''}`, {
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
      const response = await fetch(url, {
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

        <div className="mt-6 overflow-auto rounded-xl border bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left">
              <tr>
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
                  <td className="p-6 text-center text-slate-500" colSpan={6}>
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

interface AdminOutboxRow {
  kind: string;
  aggregateId: string;
  generation: number;
  attempts: number;
  availableAt: string;
  lastError: string | null;
}

interface AdminFlagRow {
  key: string;
  enabled: boolean;
  payload: unknown;
  scope: 'organization' | 'global' | 'default';
  globalEnabled: boolean;
  globalPayload: unknown;
}

interface AdminQueueRow {
  name: string;
  waiting: number | null;
  active: number | null;
  failed: number | null;
  delayed: number | null;
}

function AdminScreen() {
  const [health, setHealth] = useState<Health | null>(null);
  const [outbox, setOutbox] = useState<AdminOutboxRow[]>([]);
  const [flags, setFlags] = useState<AdminFlagRow[]>([]);
  const [queues, setQueues] = useState<AdminQueueRow[]>([]);
  const [queueOutbox, setQueueOutbox] = useState<{ pending: number; stale: number } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void loadAdmin();
  }, []);

  async function loadAdmin() {
    setMessage(null);
    const [healthRes, outboxRes, flagsRes, queuesRes] = await Promise.all([
      fetch('/api/v1/admin/health', { credentials: 'include' }),
      fetch('/api/v1/admin/outbox?status=pending&limit=50', { credentials: 'include' }),
      fetch('/api/v1/admin/flags', { credentials: 'include' }),
      fetch('/api/v1/admin/queues', { credentials: 'include' }),
    ]);
    if (!healthRes.ok || !outboxRes.ok || !flagsRes.ok || !queuesRes.ok) {
      setMessage(
        healthRes.status === 401
          ? 'Cần đăng nhập trước khi mở /admin.'
          : 'Trang admin chỉ dành cho Owner/Admin.',
      );
      if (healthRes.ok) setHealth((await healthRes.json()) as Health);
      return;
    }
    setHealth((await healthRes.json()) as Health);
    setOutbox(((await outboxRes.json()) as { data: AdminOutboxRow[] }).data);
    setFlags(((await flagsRes.json()) as { data: AdminFlagRow[] }).data);
    const queueBody = (await queuesRes.json()) as {
      data: AdminQueueRow[];
      outbox: { pending: number; stale: number };
    };
    setQueues(queueBody.data);
    setQueueOutbox(queueBody.outbox);
  }

  async function toggleFlag(flag: AdminFlagRow, scope: 'organization' | 'global') {
    const csrf = readCookie('phobo_csrf') ?? '';
    const enabled = scope === 'global' ? !flag.globalEnabled : !flag.enabled;
    const payload = scope === 'global' ? flag.globalPayload : flag.payload;
    const response = await fetch('/api/v1/admin/flags', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ key: flag.key, enabled, payload, scope }),
    });
    const body = (await response.json()) as AdminFlagRow & { error?: { message?: string } };
    if (!response.ok) {
      setMessage(body.error?.message ?? 'Không cập nhật được feature flag.');
      return;
    }
    setMessage(`Đã cập nhật ${flag.key} ở scope ${scope}.`);
    await loadAdmin();
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 p-8">
      <div className="max-w-6xl">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold">Admin operations</h1>
            <p className="text-slate-600 mt-1">Health, worker heartbeat, outbox và feature flags.</p>
          </div>
          <a className="underline text-sm" href="/">
            Về trang chính
          </a>
        </div>
        {message && <p className="mt-4 text-sm">{message}</p>}
        {health && (
          <>
            <section className="mt-6 grid gap-3 md:grid-cols-4">
              <AdminCard title="Status" value={health.status} />
              <AdminCard title="DB" value={`${health.db.ok ? 'OK' : 'FAIL'} · ${health.db.latencyMs}ms`} />
              <AdminCard
                title="Redis"
                value={
                  health.redis.ok === null
                    ? 'N/A'
                    : `${health.redis.ok ? 'OK' : 'FAIL'} · ${health.redis.latencyMs}ms`
                }
              />
              <AdminCard
                title="Disk"
                value={`${health.disk.freePct.toFixed(1)}% · ${formatBytes(health.disk.freeBytes)}`}
              />
              <AdminCard title="Outbox pending" value={String(health.outbox.pending)} />
              <AdminCard title="Claim stale" value={String(health.outbox.claimedStale)} />
              <AdminCard title="Delivery failed" value={String(health.deliveries.failed)} />
              <AdminCard title="Worker missing" value={String(health.worker.missing)} />
            </section>
            <section className="mt-6 rounded-lg border bg-white p-4">
              <h2 className="font-medium">Workers</h2>
              <table className="mt-3 min-w-full text-sm">
                <thead>
                  <tr className="text-left">
                    <th className="p-2">Worker</th>
                    <th>Version</th>
                    <th>Last seen</th>
                    <th>Age</th>
                  </tr>
                </thead>
                <tbody>
                  {health.worker.instances.map((worker) => (
                    <tr key={worker.workerId} className="border-t">
                      <td className="p-2 font-mono">{worker.workerId}</td>
                      <td>{worker.version}</td>
                      <td>{new Date(worker.lastSeenAt).toLocaleString()}</td>
                      <td>{worker.ageSec}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
        <section className="mt-6 rounded-lg border bg-white p-4 overflow-auto">
          <h2 className="font-medium">Queues</h2>
          {queueOutbox && (
            <p className="mt-1 text-xs text-slate-500">
              DB outbox: {queueOutbox.pending} pending · {queueOutbox.stale} stale
            </p>
          )}
          <table className="mt-3 min-w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="p-2">Queue</th>
                <th>Waiting</th>
                <th>Active</th>
                <th>Failed</th>
                <th>Delayed</th>
              </tr>
            </thead>
            <tbody>
              {queues.map((queue) => (
                <tr key={queue.name} className="border-t">
                  <td className="p-2 font-mono">{queue.name}</td>
                  <td>{queue.waiting ?? 'N/A'}</td>
                  <td>{queue.active ?? 'N/A'}</td>
                  <td>{queue.failed ?? 'N/A'}</td>
                  <td>{queue.delayed ?? 'N/A'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="mt-6 rounded-lg border bg-white p-4 overflow-auto">
          <h2 className="font-medium">Pending outbox</h2>
          <table className="mt-3 min-w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="p-2">Kind</th>
                <th>Aggregate</th>
                <th>Gen</th>
                <th>Attempts</th>
                <th>Available</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {outbox.map((row) => (
                <tr key={`${row.kind}:${row.aggregateId}:${row.generation}`} className="border-t">
                  <td className="p-2">{row.kind}</td>
                  <td className="font-mono">{row.aggregateId}</td>
                  <td>{row.generation}</td>
                  <td>{row.attempts}</td>
                  <td>{new Date(row.availableAt).toLocaleString()}</td>
                  <td>{row.lastError ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="mt-6 rounded-lg border bg-white p-4">
          <h2 className="font-medium">Feature flags</h2>
          <div className="mt-3 divide-y">
            {flags.map((flag) => (
              <div key={flag.key} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-mono text-sm">{flag.key}</div>
                  <div className="text-xs text-slate-500">
                    {flag.scope} · {flag.enabled ? 'enabled' : 'disabled'}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    className="border rounded px-3 py-1 text-sm"
                    type="button"
                    onClick={() => void toggleFlag(flag, 'organization')}
                  >
                    Toggle org
                  </button>
                  <button
                    className="border rounded px-3 py-1 text-sm"
                    type="button"
                    onClick={() => void toggleFlag(flag, 'global')}
                  >
                    Toggle global
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}

function AdminCard({ title, value }: { title: string; value: string }) {
  return (
    <div className="rounded-lg border bg-white p-4">
      <div className="text-xs uppercase text-slate-500">{title}</div>
      <div className="mt-1 font-medium">{value}</div>
    </div>
  );
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}

function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return value ? decodeURIComponent(value.slice(prefix.length)) : null;
}

interface AuditRow {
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

function AuditScreen() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [action, setAction] = useState('');
  const [actorUserId, setActorUserId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadAudit();
  }, []);

  async function loadAudit(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    const query = new URLSearchParams();
    if (action) query.set('action', action);
    if (actorUserId) query.set('actor_user_id', actorUserId);
    if (from) query.set('from', new Date(from).toISOString());
    if (to) query.set('to', new Date(to).toISOString());
    const response = await fetch('/api/v1/audit?' + query.toString(), { credentials: 'include' });
    const body = (await response.json()) as { data?: AuditRow[]; error?: { message?: string } };
    if (!response.ok) return setError(body.error?.message ?? 'Không tải được audit log');
    setRows(body.data ?? []);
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
          <button className="border rounded px-3 py-2 md:col-span-4" type="submit">
            Lọc
          </button>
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
                  <td className="p-3 whitespace-nowrap">{new Date(row.createdAt).toLocaleString()}</td>
                  <td className="p-3 font-mono">{row.action}</td>
                  <td className="p-3">
                    {row.actor
                      ? row.actor.email + ' · ' + row.actor.displayName
                      : (row.actorUserId ?? 'system')}
                  </td>
                  <td className="p-3">{row.targetType + (row.targetId ? ':' + row.targetId : '')}</td>
                  <td className="p-3 font-mono text-xs">
                    <pre>{JSON.stringify(row.payload, null, 2)}</pre>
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
