import { apiFetch } from '../../lib/api';
import { useEffect, useState, type FormEvent } from 'react';
import type { AuthMeResponse } from '../../lib/models';
import { readCookie } from '../admin/AdminScreen';
import { formatDateTime } from '../../lib/format';
import { showToast } from '../../components/Toast';

export const NOTIFICATION_EVENT_OPTIONS = [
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
  [
    'digest.weekly',
    'Báo cáo hằng tuần',
    'Tóm tắt followers, Page tăng/giảm, kết quả đăng bài và kết nối mỗi tuần.',
  ],
] as const;

export const OPERATIONAL_ALERT_EVENTS = [
  'worker.heartbeat_missed',
  'worker.job_failed',
  'jobs.failure_rate',
  'outbox.backlog',
  'connection.needs_reconnect',
  'page.capability_changed',
  'media.disk_low',
  'publication.failed',
  'publication.needs_review',
] as const;

export function toggleOperationalEvents(current: string[]): string[] {
  const allSelected = OPERATIONAL_ALERT_EVENTS.every((event) => current.includes(event));
  if (allSelected) return current.filter((event) => !OPERATIONAL_ALERT_EVENTS.includes(event as never));
  return [...new Set([...current, ...OPERATIONAL_ALERT_EVENTS])];
}

export function notificationEventLabel(eventType?: string): string {
  if (!eventType) return 'Không rõ sự kiện';
  const option = NOTIFICATION_EVENT_OPTIONS.find(([event]) => event === eventType);
  return option ? `${option[1]} · ${eventType}` : eventType;
}

export interface NotificationChannelView {
  id: string;
  kind: string;
  chatIdMasked: string;
  events: string[];
  enabled: boolean;
  dailyReportHour?: number | null;
  daily_report_hour?: number | null;
  updatedAt: string;
}

export interface NotificationLogView {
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

export function NotificationsScreen() {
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
    void apiFetch('/api/v1/auth/me', { credentials: 'include' })
      .then(async (response) => (response.ok ? ((await response.json()) as AuthMeResponse) : null))
      .then((body) => setCanManage(['owner', 'admin'].includes(body?.role?.toLowerCase() ?? '')))
      .catch(() => setCanManage(false));
  }, []);

  async function loadNotifications() {
    setMessage(null);
    const [channelResponse, logResponse] = await Promise.all([
      apiFetch('/api/v1/notifications/channels/telegram', { credentials: 'include' }),
      apiFetch(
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
      const response = await apiFetch('/api/v1/notifications/channels/telegram', {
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
        const failure = body.error?.message ?? 'Không lưu được cấu hình Telegram.';
        setMessage(failure);
        showToast(failure, 'error');
        return;
      }
      setChannel(body.data ?? null);
      setBotToken('');
      setChatId('');
      setMessage('Đã lưu kênh Telegram.');
      showToast('Đã lưu kênh Telegram.', 'success');
      await loadNotifications();
    } finally {
      setBusy(false);
    }
  }

  async function testChannel() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await apiFetch('/api/v1/notifications/channels/telegram/test', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-csrf-token': readCookie('phobo_csrf') ?? '' },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      const result = response.ok ? 'Đã gửi tin nhắn kiểm tra.' : (body.error?.message ?? 'Gửi thử thất bại.');
      setMessage(result);
      showToast(result, response.ok ? 'success' : 'error');
      if (response.ok) await loadNotifications();
    } finally {
      setBusy(false);
    }
  }

  async function testWeeklyReport() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await apiFetch('/api/v1/notifications/channels/telegram/test-weekly', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-csrf-token': readCookie('phobo_csrf') ?? '' },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      const result = response.ok
        ? 'Đã gửi thử báo cáo tuần.'
        : (body.error?.message ?? 'Gửi thử báo cáo tuần thất bại.');
      setMessage(result);
      showToast(result, response.ok ? 'success' : 'error');
      if (response.ok) await loadNotifications();
    } finally {
      setBusy(false);
    }
  }

  async function detectChats() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await apiFetch('/api/v1/notifications/channels/telegram/detect-chat', {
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
        const failure = body.error?.message ?? 'Không lấy được Chat ID.';
        setMessage(failure);
        showToast(failure, 'error');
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
      showToast('Không kết nối được API Telegram.', 'error');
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
      const response = await apiFetch('/api/v1/notifications/log/' + encodeURIComponent(id) + '/retry', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-csrf-token': readCookie('phobo_csrf') ?? '' },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      const result = response.ok
        ? 'Đã yêu cầu gửi lại thông báo.'
        : response.status === 404
          ? 'Thông báo không còn ở trạng thái lỗi hoặc đã được gửi lại. Hãy tải lại lịch sử.'
          : (body.error?.message ?? 'Không gửi lại được.');
      setMessage(result);
      showToast(result, response.ok ? 'success' : 'error');
      if (response.ok) await loadNotifications();
    } catch {
      setMessage('Không kết nối được API.');
      showToast('Không kết nối được API.', 'error');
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
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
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
            <div className="flex flex-wrap gap-2">
              <button
                className="rounded border px-3 py-2 text-sm"
                type="button"
                disabled={!channel || busy}
                onClick={() => void testChannel()}
              >
                Gửi thử
              </button>
              <button
                className="rounded border px-3 py-2 text-sm"
                type="button"
                disabled={!channel || busy}
                onClick={() => void testWeeklyReport()}
              >
                Gửi thử báo cáo tuần
              </button>
            </div>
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
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm font-medium">Sự kiện nhận thông báo</div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={OPERATIONAL_ALERT_EVENTS.every((event) => events.includes(event))}
                    onChange={() => setEvents((current) => toggleOperationalEvents(current))}
                  />
                  Chọn tất cả cảnh báo vận hành
                </label>
              </div>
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

        <section className="mt-6 rounded-xl border bg-white p-5">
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
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full text-sm">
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
                      <td className="p-2 whitespace-nowrap" title={row.createdAt}>
                        {formatDateTime(row.createdAt)}
                      </td>
                      <td className="p-2 text-xs" title={`Event ID: ${row.eventId}`}>
                        {notificationEventLabel(row.eventType ?? row.event_type)}
                      </td>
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
          </div>
        </section>
      </div>
    </main>
  );
}

export default NotificationsScreen;
