import { useEffect, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import InsightsScreen from './InsightsScreen';
import { AuthMfaChallengeScreen, AuthMfaSetupScreen, AuthSessionsScreen } from './AuthMfaScreens';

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

interface AuthMeResponse {
  user: { id: string; email: string; displayName: string };
  organization: { id: string; name: string; slug: string };
  role: string;
  organizations: Array<{ id: string; name: string; slug: string; role: string }>;
  mfa_enabled?: boolean;
  mfa_required?: boolean;
}

interface OrgMemberView {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  role: string;
  acceptedAt: string | null;
  disabledAt: string | null;
}

export default function App() {
  if (window.location.pathname === '/auth/mfa/setup') return <AuthMfaSetupScreen />;
  if (window.location.pathname === '/auth/mfa') return <AuthMfaChallengeScreen />;
  if (window.location.pathname === '/auth/sessions') return <AuthSessionsScreen />;
  if (window.location.pathname === '/pages') return <PagesScreen />;
  if (window.location.pathname === '/audit') return <AuditScreen />;
  if (window.location.pathname === '/admin') return <AdminScreen />;
  if (window.location.pathname === '/notifications') return <NotificationsScreen />;
  if (window.location.pathname === '/meta/connections') return <MetaConnectionsScreen />;
  if (window.location.pathname === '/media') return <MediaScreen />;
  if (window.location.pathname === '/content') return <ContentListScreen />;
  if (window.location.pathname === '/publications') return <PublicationsScreen />;
  if (window.location.pathname === '/campaigns') return <CampaignListScreen />;
  if (window.location.pathname.startsWith('/campaigns/')) {
    return (
      <CampaignDetailScreen
        campaignId={decodeURIComponent(window.location.pathname.slice('/campaigns/'.length))}
      />
    );
  }
  if (window.location.pathname === '/insights') return <InsightsScreen />;
  if (window.location.pathname.startsWith('/content/')) {
    return (
      <ContentDetailScreen itemId={decodeURIComponent(window.location.pathname.slice('/content/'.length))} />
    );
  }
  const inviteToken = window.location.pathname.startsWith('/invite/')
    ? window.location.pathname.slice('/invite/'.length)
    : null;
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('owner@tdh.local');
  const [password, setPassword] = useState('');
  const [csrf, setCsrf] = useState<string | null>(null);
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [org, setOrg] = useState<unknown>(null);
  const [members, setMembers] = useState<OrgMemberView[] | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [acceptUrl, setAcceptUrl] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');

  useEffect(() => {
    setCsrf(readCookie('phobo_csrf'));
    void loadMe();
  }, []);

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
    const body = (await r.json()) as {
      csrfToken?: string;
      mfa_required?: boolean;
      error?: { message?: string };
    };
    if (!r.ok) return setError(body.error?.message ?? 'Đăng nhập thất bại');
    if (r.status === 202 || body.mfa_required) {
      window.location.assign('/auth/mfa');
      return;
    }
    setCsrf(body.csrfToken ?? null);
    await loadMe();
  }

  async function loadMe() {
    const r = await fetch('/api/v1/auth/me', { credentials: 'include' });
    if (!r.ok) {
      setMe(null);
      return;
    }
    const body = (await r.json()) as AuthMeResponse;
    setMe(body);
    if (body.mfa_required) window.location.assign('/auth/mfa/setup');
  }

  async function loadOrg() {
    const [o, m] = await Promise.all([
      fetch('/api/v1/org', { credentials: 'include' }),
      fetch('/api/v1/org/members', { credentials: 'include' }),
    ]);
    if (o.ok) setOrg(await o.json());
    if (m.ok) {
      const body = (await m.json()) as { data?: OrgMemberView[] };
      setMembers(body.data ?? []);
    } else {
      setMembers(null);
    }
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
      <nav className="mt-4 flex flex-wrap gap-4 text-sm">
        <a className="underline" href="/auth/sessions">
          Phiên đăng nhập
        </a>
        <a className="underline" href="/pages">
          Pages / Brands
        </a>
        <a className="underline" href="/media">
          Media
        </a>
        <a className="underline" href="/content">
          Nội dung
        </a>
        <a className="underline" href="/publications">
          Lịch đăng
        </a>
        <a className="underline" href="/campaigns">
          Campaigns
        </a>
        <a className="underline" href="/insights">
          Insights
        </a>
        <a className="underline" href="/notifications">
          Thông báo
        </a>
      </nav>
      {me?.mfa_required && (
        <div className="mt-4 max-w-2xl rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Tài khoản Owner/Admin bắt buộc bật MFA. Đang chuyển tới trang thiết lập…
        </div>
      )}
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
          {members && (
            <div className="mt-3 overflow-auto rounded border">
              <table className="min-w-full text-left text-xs">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="p-2">Thành viên</th>
                    <th className="p-2">Email</th>
                    <th className="p-2">Vai trò</th>
                    <th className="p-2">Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => (
                    <tr className="border-t" key={member.id}>
                      <td className="p-2">{member.displayName}</td>
                      <td className="p-2 font-mono">{member.email}</td>
                      <td className="p-2">{member.role}</td>
                      <td className="p-2">{member.disabledAt ? 'Đã vô hiệu hóa' : 'Đang hoạt động'}</td>
                    </tr>
                  ))}
                  {members.length === 0 && (
                    <tr>
                      <td className="p-2 text-slate-500" colSpan={4}>
                        Chưa có thành viên.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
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
  ['worker.heartbeat_missed', 'Worker mất kết nối', 'Không nhận được nhịp hoạt động của worker.'],
  ['worker.heartbeat_restored', 'Worker hoạt động lại', 'Worker đã kết nối trở lại.'],
  ['worker.job_failed', 'Job xử lý lỗi', 'Một job xử lý thất bại.'],
  ['jobs.failure_rate', 'Nhiều job lỗi', 'Số job thất bại trong một giờ vượt ngưỡng.'],
  ['outbox.backlog', 'Hàng đợi ùn tắc', 'Nhiều job đang chờ xử lý quá lâu.'],
  ['outbox.backlog_cleared', 'Hàng đợi phục hồi', 'Số job tồn đọng đã giảm dưới ngưỡng.'],
  ['connection.needs_reconnect', 'Cần kết nối lại Facebook', 'Kết nối Page cần xác thực lại.'],
  ['page.capability_changed', 'Quyền Page thay đổi', 'Khả năng thao tác trên Page đã thay đổi.'],
  ['media.disk_low', 'Sắp hết dung lượng', 'Dung lượng ổ lưu media xuống thấp.'],
  ['media.disk_recovered', 'Dung lượng phục hồi', 'Dung lượng ổ lưu media đã an toàn.'],
  ['campaign.completed', 'Chiến dịch hoàn tất', 'Chiến dịch đã xử lý hết lịch đăng.'],
  ['publication.published', 'Đăng bài thành công', 'Bài đăng đã được xuất bản.'],
  ['publication.failed', 'Đăng bài thất bại', 'Bài đăng gặp lỗi.'],
  ['publication.needs_review', 'Bài đăng cần kiểm tra', 'Cần người vận hành xác minh kết quả đăng.'],
  ['digest.daily', 'Báo cáo hằng ngày', 'Tổng hợp hoạt động 24 giờ qua.'],
] as const;

interface NotificationChannelView {
  id: string;
  kind: string;
  chatIdMasked: string;
  events: string[];
  enabled: boolean;
  dailyReportHour?: number | null;
  daily_report_hour?: number | null;
  updatedAt: string;
}

interface NotificationLogView {
  id: string;
  eventId: string;
  dedupKey: string;
  sentAt: string | null;
  error: string | null;
  eventType?: string;
  event_type?: string;
  status?: string;
  createdAt: string;
}

function NotificationsScreen() {
  const [channel, setChannel] = useState<NotificationChannelView | null>(null);
  const [logs, setLogs] = useState<NotificationLogView[]>([]);
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [dailyReportHour, setDailyReportHour] = useState<number | null>(null);
  const [detectedChats, setDetectedChats] = useState<
    Array<{ id: string; type: string; title_or_name: string }>
  >([]);
  const [eventFilter, setEventFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [canManage, setCanManage] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retryingLogId, setRetryingLogId] = useState<string | null>(null);

  useEffect(() => {
    void loadNotifications();
    void fetch('/api/v1/auth/me', { credentials: 'include' })
      .then(async (response) => (response.ok ? ((await response.json()) as AuthMeResponse) : null))
      .then((body) => setCanManage(['owner', 'admin'].includes(body?.role?.toLowerCase() ?? '')))
      .catch(() => setCanManage(false));
  }, []);

  async function loadNotifications() {
    setMessage(null);
    const [channelResponse, logResponse] = await Promise.all([
      fetch('/api/v1/notifications/channels/telegram', { credentials: 'include' }),
      fetch(
        '/api/v1/notifications/log?' +
          new URLSearchParams({
            limit: '50',
            ...(eventFilter ? { event_type: eventFilter } : {}),
            ...(statusFilter ? { status: statusFilter } : {}),
          }),
        { credentials: 'include' },
      ),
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
    setDailyReportHour(channelBody.data?.dailyReportHour ?? channelBody.data?.daily_report_hour ?? null);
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
          daily_report_hour: dailyReportHour,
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

  async function detectChats() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch('/api/v1/notifications/channels/telegram/detect-chat', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': readCookie('phobo_csrf') ?? '' },
        body: JSON.stringify(botToken.trim() ? { botToken: botToken.trim() } : {}),
      });
      const body = (await response.json()) as {
        data?: { chats?: Array<{ id: string; type: string; title_or_name: string }> };
        chats?: Array<{ id: string; type: string; title_or_name: string }>;
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(body.error?.message ?? 'Không lấy được Chat ID.');
        return;
      }
      const chats = body.data?.chats ?? body.chats ?? [];
      setDetectedChats(chats);
      setMessage(
        chats.length
          ? 'Chọn cuộc trò chuyện bên dưới.'
          : 'Chưa tìm thấy tin nhắn. Hãy gửi tin cho bot và thử lại.',
      );
    } catch {
      setMessage('Không kết nối được API Telegram.');
    } finally {
      setBusy(false);
    }
  }

  async function retryLog(id: string) {
    if (busy || retryingLogId) return;
    setRetryingLogId(id);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch('/api/v1/notifications/log/' + encodeURIComponent(id) + '/retry', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-csrf-token': readCookie('phobo_csrf') ?? '' },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      setMessage(
        response.ok
          ? 'Đã yêu cầu gửi lại thông báo.'
          : response.status === 404
            ? 'Thông báo không còn ở trạng thái lỗi hoặc đã được gửi lại. Hãy tải lại lịch sử.'
            : (body.error?.message ?? 'Không gửi lại được.'),
      );
      if (response.ok) await loadNotifications();
    } catch {
      setMessage('Không kết nối được API.');
    } finally {
      setRetryingLogId(null);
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
            <div className="rounded-lg bg-slate-50 p-3 text-sm">
              <p>
                Gửi 1 tin bất kỳ cho bot rồi bấm <strong>Tự động lấy chat id</strong>.
              </p>
              <button
                className="mt-2 rounded border bg-white px-3 py-2"
                type="button"
                disabled={busy || (!channel && !botToken.trim())}
                onClick={() => void detectChats()}
              >
                Tự động lấy chat id
              </button>
              {detectedChats.length > 0 && (
                <label className="mt-3 block">
                  Chọn cuộc trò chuyện
                  <select
                    className="mt-1 w-full rounded border p-2"
                    value={chatId}
                    onChange={(e) => setChatId(e.target.value)}
                  >
                    <option value="">Chọn Chat ID</option>
                    {detectedChats.map((chat) => (
                      <option key={chat.id} value={String(chat.id)}>
                        {chat.title_or_name} ({chat.type}) — {chat.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <label className="block text-sm">
              Giờ gửi báo cáo hằng ngày (theo múi giờ tổ chức)
              <select
                className="mt-1 block w-full max-w-xs rounded border p-2"
                value={dailyReportHour ?? 'off'}
                onChange={(e) => setDailyReportHour(e.target.value === 'off' ? null : Number(e.target.value))}
              >
                <option value="off">Tắt báo cáo ngày</option>
                {Array.from({ length: 24 }, (_, hour) => (
                  <option key={hour} value={hour}>
                    {String(hour).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </label>
            <div>
              <div className="text-sm font-medium">Sự kiện nhận thông báo</div>
              <div className="mt-2 grid gap-2 md:grid-cols-2">
                {NOTIFICATION_EVENT_OPTIONS.map(([event, title, description]) => (
                  <label className="flex items-start gap-2 rounded border p-2 text-sm" key={event}>
                    <input
                      type="checkbox"
                      checked={events.includes(event)}
                      onChange={() => toggleEvent(event)}
                    />
                    <span>
                      <strong className="block">{title}</strong>
                      <span className="block text-xs text-slate-600">{description}</span>
                      <span className="font-mono text-xs text-slate-500">{event}</span>
                    </span>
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
          <div className="mt-3 flex flex-wrap gap-3 text-sm">
            <label>
              Loại sự kiện{' '}
              <select
                className="ml-2 rounded border p-2"
                value={eventFilter}
                onChange={(e) => setEventFilter(e.target.value)}
              >
                <option value="">Tất cả</option>
                {NOTIFICATION_EVENT_OPTIONS.map(([event, title]) => (
                  <option key={event} value={event}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Trạng thái{' '}
              <select
                className="ml-2 rounded border p-2"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="">Tất cả</option>
                <option value="sent">Đã gửi</option>
                <option value="error">Lỗi</option>
                <option value="pending">Đang xử lý</option>
              </select>
            </label>
            <button
              type="button"
              className="rounded border px-3 py-2"
              disabled={busy}
              onClick={() => void loadNotifications()}
            >
              Lọc
            </button>
          </div>
          <table className="mt-3 min-w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="p-2">Thời gian</th>
                <th className="p-2">Event</th>
                <th className="p-2">Trạng thái</th>
                <th className="p-2">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {logs
                .filter(
                  (row) =>
                    (!eventFilter || (row.eventType ?? row.event_type ?? row.eventId) === eventFilter) &&
                    (!statusFilter ||
                      (row.status ?? (row.sentAt ? 'sent' : row.error ? 'error' : 'pending')) ===
                        statusFilter),
                )
                .map((row) => (
                  <tr className="border-b" key={row.id}>
                    <td className="p-2 whitespace-nowrap">{new Date(row.createdAt).toLocaleString()}</td>
                    <td className="p-2 font-mono text-xs">{row.eventId}</td>
                    <td className="p-2">
                      {row.sentAt ? 'Đã gửi' : row.error ? 'Lỗi: ' + row.error : 'Đang xử lý'}
                    </td>
                    <td className="p-2">
                      {canManage && (row.status === 'error' || (!row.status && !!row.error)) && (
                        <button
                          type="button"
                          className="rounded border px-2 py-1"
                          disabled={busy || retryingLogId !== null}
                          onClick={() => void retryLog(row.id)}
                        >
                          Gửi lại
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              {logs.length === 0 && (
                <tr>
                  <td className="p-3 text-slate-500" colSpan={4}>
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

type ContentTypeName = 'text' | 'photo' | 'multi_photo' | 'link' | 'video' | 'reel' | 'story';

interface ContentListRow {
  id: string;
  title: string;
  contentType: ContentTypeName;
  status: string;
  brandId: string | null;
  currentVersionId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ContentMediaLink {
  mediaAsset: {
    id: string;
    kind: 'image' | 'video';
    originalName: string;
    status: string;
    storageKey: string;
    sha256: string;
  };
}

interface ContentVersionRow {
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

interface ContentVariantRow {
  id: string;
  facebookPageId: string;
  bodyOverride: string | null;
  linkOverride: string | null;
  mediaMode: 'inherit' | 'override';
  facebookPage: { id: string; name: string };
  media: ContentMediaLink[];
}

interface ApprovalRow {
  id: string;
  contentVersionId: string;
  decision: 'approved' | 'rejected';
  note: string | null;
  decidedBy: string;
  decidedAt: string;
}

interface ContentDetailRow extends ContentListRow {
  currentVersion: ContentVersionRow | null;
  variants: ContentVariantRow[];
  versions: ContentVersionRow[];
  approvals: ApprovalRow[];
}

function ContentListScreen() {
  const [rows, setRows] = useState<ContentListRow[]>([]);
  const [media, setMedia] = useState<MediaRow[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [contentType, setContentType] = useState('');
  const [title, setTitle] = useState('');
  const [newType, setNewType] = useState<ContentTypeName>('text');
  const [body, setBody] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [seedComments, setSeedComments] = useState('');
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void Promise.all([loadContent(), loadReadyMedia()]);
  }, []);

  async function loadContent(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    const query = new URLSearchParams();
    if (q.trim()) query.set('q', q.trim());
    if (status) query.set('status', status);
    if (contentType) query.set('content_type', contentType);
    const response = await fetch('/api/v1/content' + (query.size ? '?' + query.toString() : ''), {
      credentials: 'include',
    });
    const result = (await response.json()) as { data?: ContentListRow[]; error?: { message?: string } };
    if (!response.ok) return setError(result.error?.message ?? 'Không tải được danh sách nội dung.');
    setRows(result.data ?? []);
  }

  async function loadReadyMedia() {
    const response = await fetch('/api/v1/media?status=ready', { credentials: 'include' });
    if (!response.ok) return;
    const result = (await response.json()) as MediaListResponse;
    setMedia(result.data ?? []);
  }

  async function createContent(e: FormEvent) {
    e.preventDefault();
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
    setMessage(null);
    try {
      const response = await fetch('/api/v1/content', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({
          title: title.trim(),
          content_type: newType,
          body: body || null,
          link_url: linkUrl || null,
          seed_comments: splitLines(seedComments),
          media_ids: mediaIds,
        }),
      });
      const result = (await response.json()) as {
        data?: ContentListRow;
        error?: { message?: string; details?: unknown };
      };
      if (!response.ok) {
        setError(result.error?.message ?? 'Không tạo được nội dung.');
        return;
      }
      setMessage('Đã tạo nội dung và version 1.');
      setTitle('');
      setBody('');
      setLinkUrl('');
      setSeedComments('');
      setMediaIds([]);
      await loadContent();
      if (result.data?.id) window.location.href = '/content/' + encodeURIComponent(result.data.id);
    } finally {
      setBusy(false);
    }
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
          <div className="flex gap-3 text-sm">
            <a className="underline" href="/media">
              Kho media
            </a>
            <a className="underline" href="/">
              Về trang chính
            </a>
          </div>
        </div>

        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}
        {message && (
          <p className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm">{message}</p>
        )}

        <section className="mt-6 rounded-xl border bg-white p-5">
          <h2 className="font-medium">Tạo nội dung</h2>
          <form className="mt-4 space-y-4" onSubmit={createContent}>
            <div className="grid gap-3 md:grid-cols-2">
              <input
                className="rounded border p-2"
                placeholder="Tiêu đề"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
              <select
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
            <textarea
              className="min-h-28 w-full rounded border p-2"
              placeholder="Body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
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
                  : 'Video/Reel: chọn đúng một video ready. Reel tối đa 90 giây theo giới hạn kiểm tra trong ứng dụng; định dạng dọc 9:16 được khuyến nghị.'}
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
            />
            <button className="rounded border px-4 py-2" disabled={busy || !title.trim()} type="submit">
              {busy ? 'Đang lưu...' : 'Tạo nội dung'}
            </button>
          </form>
        </section>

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
          <div className="mt-4 overflow-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="p-3">Tiêu đề</th>
                  <th className="p-3">Loại</th>
                  <th className="p-3">Trạng thái</th>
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
                    <td className="p-3">{row.status}</td>
                    <td className="p-3 whitespace-nowrap">{new Date(row.updatedAt).toLocaleString()}</td>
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

function ContentDetailScreen({ itemId }: { itemId: string }) {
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

  useEffect(() => {
    void loadAll();
  }, [itemId]);

  async function loadAll() {
    setError(null);
    const [contentResponse, mediaResponse, pagesResponse] = await Promise.all([
      fetch('/api/v1/content/' + encodeURIComponent(itemId), { credentials: 'include' }),
      fetch('/api/v1/media?status=ready', { credentials: 'include' }),
      fetch('/api/v1/pages?status=active', { credentials: 'include' }),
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
      const response = await fetch(url, {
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
        setError(
          (result.error?.code ? result.error.code + ': ' : '') +
            (result.error?.message ?? 'Yêu cầu thất bại.'),
        );
        return false;
      }
      setMessage(success);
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
          <a className="text-sm underline" href="/content">
            Về danh sách
          </a>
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
              <textarea
                className="min-h-32 w-full rounded border p-2"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Body"
              />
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
              <MediaPicker rows={media} selected={versionMediaIds} onChange={setVersionMediaIds} />
              <input
                className="w-full rounded border p-2"
                value={changeNote}
                onChange={(e) => setChangeNote(e.target.value)}
                placeholder="Ghi chú thay đổi"
              />
              <button className="rounded border px-3 py-2" disabled={busy} type="submit">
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
                <MediaPicker rows={media} selected={variantMediaIds} onChange={setVariantMediaIds} />
              )}
              <button className="rounded border px-3 py-2" disabled={busy || !pageId} type="submit">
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
              disabled={busy || item.status !== 'draft'}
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
              disabled={busy || item.status !== 'pending_approval'}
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
              disabled={busy || item.status !== 'pending_approval' || !rejectNote.trim()}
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
              disabled={busy || item.status === 'archived'}
              onClick={() =>
                void mutate(
                  '/api/v1/content/' + encodeURIComponent(itemId) + '/archive',
                  'POST',
                  undefined,
                  'Đã archive nội dung.',
                )
              }
            >
              Archive
            </button>
          </div>
        </section>

        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border bg-white p-5">
            <h2 className="font-medium">Lịch sử version</h2>
            <div className="mt-3 space-y-3">
              {item.versions.map((version) => (
                <article className="rounded border p-3 text-sm" key={version.id}>
                  <div className="font-medium">
                    v{version.versionNo} {version.id === item.currentVersionId ? '· current' : ''}
                  </div>
                  <div className="mt-1 whitespace-pre-wrap text-slate-700">{version.body || '—'}</div>
                  <div className="mt-1 text-xs text-slate-500">
                    {new Date(version.createdAt).toLocaleString()} ·{' '}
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
                    {approval.note || '—'} · {new Date(approval.decidedAt).toLocaleString()}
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

function MediaPicker({
  rows,
  selected,
  onChange,
}: {
  rows: MediaRow[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <div>
      <div className="text-sm font-medium">Media ready</div>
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
    </div>
  );
}

function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

type CampaignStatus = 'draft' | 'active' | 'paused' | 'completed' | 'cancelled';
type CampaignScheduleMode = 'fixed_slots' | 'interval';
type CampaignDistribution = 'round_robin' | 'all_contents_each_page';

interface CampaignSettingsView {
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

interface CampaignRow {
  id: string;
  name: string;
  status: CampaignStatus;
  brandId: string | null;
  startsAt: string;
  endsAt: string | null;
  settings: CampaignSettingsView;
  createdAt: string;
  updatedAt: string;
}

interface CampaignDetailRow extends CampaignRow {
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

interface CampaignWarning {
  code: string;
  pageId?: string;
  contentId?: string;
  scheduledAt?: string;
  message: string;
}

interface CampaignPreviewRow {
  pageId: string;
  contentItemId: string;
  scheduledAtUtc: string;
  versionId: string;
  approvalId: string;
  pageName: string;
  contentTitle: string;
}

interface CampaignPreviewResult {
  plan: CampaignPreviewRow[];
  warnings: CampaignWarning[];
  excluded: CampaignWarning[];
  plan_hash: string;
  counts: { pages: number; contents: number; planned: number; excluded: number; warnings: number };
}

interface CampaignProgressView {
  campaignId: string;
  status: CampaignStatus;
  counts: Record<string, number>;
  total: number;
  nextScheduledAt: string | null;
  lastPublishedAt: string | null;
}

function CampaignListScreen() {
  const [rows, setRows] = useState<CampaignRow[]>([]);
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('Asia/Ho_Chi_Minh');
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
    void loadCampaigns();
  }, []);

  async function loadCampaigns() {
    setError(null);
    const response = await fetch('/api/v1/campaigns?limit=200', { credentials: 'include' });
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
      const response = await fetch('/api/v1/campaigns', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({
          name: name.trim(),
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
      window.location.href = '/campaigns/' + encodeURIComponent(body.data.id);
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
            <h1 className="text-2xl font-semibold">Campaigns</h1>
            <p className="mt-1 text-sm text-slate-600">
              Tạo chiến dịch, chọn Page/nội dung và sinh lịch đăng.
            </p>
          </div>
          <div className="flex gap-4 text-sm">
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

        <section className="mt-6 rounded-xl border bg-white p-5">
          <h2 className="font-medium">Tạo campaign</h2>
          <form className="mt-4 space-y-4" onSubmit={createCampaign}>
            <div className="grid gap-3 md:grid-cols-3">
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
                Timezone
                <input
                  className="mt-1 w-full rounded border p-2"
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                />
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
            <button className="rounded border px-4 py-2" disabled={busy || !name.trim()} type="submit">
              {busy ? 'Đang tạo...' : 'Tạo và mở wizard'}
            </button>
          </form>
        </section>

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
                  <td className="p-3 whitespace-nowrap">{new Date(row.startsAt).toLocaleString()}</td>
                  <td className="p-3 whitespace-nowrap">
                    {row.endsAt ? new Date(row.endsAt).toLocaleString() : '—'}
                  </td>
                  <td className="p-3 whitespace-nowrap">{new Date(row.updatedAt).toLocaleString()}</td>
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
      </div>
    </main>
  );
}

function CampaignDetailScreen({ campaignId }: { campaignId: string }) {
  const [campaign, setCampaign] = useState<CampaignDetailRow | null>(null);
  const [pages, setPages] = useState<PageRow[]>([]);
  const [groups, setGroups] = useState<PageGroupRow[]>([]);
  const [tags, setTags] = useState<PageTagRow[]>([]);
  const [contents, setContents] = useState<ContentListRow[]>([]);
  const [pageIds, setPageIds] = useState<string[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [contentIds, setContentIds] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('Asia/Ho_Chi_Minh');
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

  useEffect(() => {
    void Promise.all([loadCampaign(), loadPickers(), loadProgress()]);
    const timer = window.setInterval(() => void loadProgress(true), 10_000);
    return () => window.clearInterval(timer);
  }, [campaignId]);

  function hydrateCampaign(row: CampaignDetailRow) {
    setCampaign(row);
    setName(row.name);
    setPageIds(row.targets.map((target) => target.facebookPageId));
    setContentIds(row.contents.map((item) => item.contentItemId));
    setGroupIds([]);
    setTagIds([]);
    const settings = row.settings;
    setTimezone(settings.timezone || 'Asia/Ho_Chi_Minh');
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
    const response = await fetch('/api/v1/campaigns/' + encodeURIComponent(campaignId), {
      credentials: 'include',
    });
    const body = (await response.json()) as { data?: CampaignDetailRow; error?: { message?: string } };
    if (!response.ok || !body.data) {
      setError(body.error?.message ?? 'Không tải được campaign.');
      return;
    }
    hydrateCampaign(body.data);
  }

  async function loadPickers() {
    const [pagesResponse, groupsResponse, tagsResponse, contentResponse] = await Promise.all([
      fetch('/api/v1/pages', { credentials: 'include' }),
      fetch('/api/v1/page-groups', { credentials: 'include' }),
      fetch('/api/v1/page-tags', { credentials: 'include' }),
      fetch('/api/v1/content?status=approved', { credentials: 'include' }),
    ]);
    if (pagesResponse.ok) setPages(((await pagesResponse.json()) as { data?: PageRow[] }).data ?? []);
    if (groupsResponse.ok) setGroups(((await groupsResponse.json()) as { data?: PageGroupRow[] }).data ?? []);
    if (tagsResponse.ok) setTags(((await tagsResponse.json()) as { data?: PageTagRow[] }).data ?? []);
    if (contentResponse.ok)
      setContents(((await contentResponse.json()) as { data?: ContentListRow[] }).data ?? []);
  }

  async function loadProgress(silent = false) {
    const response = await fetch(`/api/v1/campaigns/${encodeURIComponent(campaignId)}/progress`, {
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
      const response = await fetch(url, {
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
    const result = await campaignMutation(
      `/api/v1/campaigns/${encodeURIComponent(campaignId)}/targets`,
      {
        method: 'PUT',
        body: JSON.stringify({ page_ids: pageIds, group_ids: groupIds, tag_ids: tagIds }),
      },
      'Đã lưu Page targets.',
    );
    if (result.ok) {
      setPreview(null);
      setGenerationKey(null);
      await loadCampaign();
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
    if (action === 'cancel' && !window.confirm('Huỷ campaign và các publication còn scheduled?')) return;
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
  const warningCount = preview?.warnings.length ?? 0;
  const exclusionCount = preview?.excluded.length ?? 0;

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
                onClick={() => void changeStatus('cancel')}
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
                Tiếp theo{' '}
                <b>{progress.nextScheduledAt ? new Date(progress.nextScheduledAt).toLocaleString() : '—'}</b>
              </div>
              <div className="rounded border p-3 text-sm">
                Đăng gần nhất{' '}
                <b>{progress.lastPublishedAt ? new Date(progress.lastPublishedAt).toLocaleString() : '—'}</b>
              </div>
              <div className="rounded border p-3 text-xs font-mono">{JSON.stringify(progress.counts)}</div>
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-500">Chưa có dữ liệu tiến độ.</p>
          )}
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Bước 1</div>
              <h2 className="font-medium">Chọn Page</h2>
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
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <CampaignCheckboxList
              title="Page trực tiếp"
              rows={pages.map((page) => ({ id: page.id, label: `${page.name} · ${page.status}` }))}
              selected={pageIds}
              onChange={setPageIds}
              disabled={!editable}
            />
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
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Đang lưu {pageIds.length} Page trực tiếp; nhóm/nhãn được API resolve thành Page cụ thể.
          </p>
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Bước 2</div>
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
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Bước 3</div>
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

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Bước 4</div>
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
              <div className="mt-4 overflow-auto rounded border">
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="border-b text-left">
                      <th className="p-2">Thời gian</th>
                      <th className="p-2">Page</th>
                      <th className="p-2">Nội dung</th>
                      <th className="p-2">Version</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.plan.map((item) => (
                      <tr
                        className="border-b"
                        key={`${item.pageId}:${item.contentItemId}:${item.scheduledAtUtc}`}
                      >
                        <td className="p-2 whitespace-nowrap">
                          {new Date(item.scheduledAtUtc).toLocaleString()}
                        </td>
                        <td className="p-2">{item.pageName}</td>
                        <td className="p-2">{item.contentTitle}</td>
                        <td className="p-2 font-mono text-xs">{item.versionId.slice(0, 8)}</td>
                      </tr>
                    ))}
                    {preview.plan.length === 0 && (
                      <tr>
                        <td className="p-3 text-slate-500" colSpan={4}>
                          Không có item hợp lệ để generate.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 break-all text-xs text-slate-500">plan_hash: {preview.plan_hash}</div>
            </>
          )}
        </section>

        <section className="mt-6 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Bước 5</div>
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
                    <td className="p-2 whitespace-nowrap">
                      {new Date(generation.createdAt).toLocaleString()}
                    </td>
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
      </div>
    </main>
  );
}

function CampaignCheckboxList({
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
  return (
    <div className="mt-4">
      <div className="text-sm font-medium">{title}</div>
      <div className="mt-2 max-h-64 space-y-1 overflow-auto rounded border p-2">
        {rows.map((row) => (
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
        {rows.length === 0 && <p className="p-2 text-sm text-slate-500">Không có dữ liệu.</p>}
      </div>
    </div>
  );
}

function CampaignMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded border p-3 text-sm">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
    </div>
  );
}

function CampaignWarnings({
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
            {row.scheduledAt ? ` · ${new Date(row.scheduledAt).toLocaleString()}` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}

function campaignToggleIds<T extends string | number>(current: T[], value: T): T[] {
  return current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
}

function campaignSettingsFromForm(input: {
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
  return {
    timezone: input.timezone.trim() || 'Asia/Ho_Chi_Minh',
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

function campaignIso(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function campaignDefaultLocalStart(): string {
  return toLocalDatetime(new Date(Date.now() + 10 * 60_000).toISOString());
}

function campaignDefaultLocalEnd(): string {
  return toLocalDatetime(new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString());
}

interface PublicationRow {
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

interface PublicationAttemptRow {
  id: string;
  attemptNo: number;
  outcome: string;
  createdAt?: string;
  startedAt?: string;
  requestSummary?: unknown;
  responseSummary?: unknown;
}

function PublicationsScreen() {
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
    const response = await fetch('/api/v1/publications?' + query.toString(), { credentials: 'include' });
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
    const response = await fetch('/api/v1/publications/' + encodeURIComponent(id), {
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
      const response = await fetch('/api/v1/publications/' + encodeURIComponent(id) + '/' + action, {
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
      const response = await fetch('/api/v1/publications', {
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

function toLocalDatetime(value: string): string {
  const d = new Date(value);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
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
