export const NOTIFICATION_EVENTS = [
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
  'jobs.failure_rate',
  'outbox.backlog',
  'outbox.backlog_cleared',
  'media.disk_recovered',
  'digest.daily',
  'digest.weekly',
  'meta.version_warning',
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENTS)[number];
export type TelegramErrorKind = 'AUTH' | 'RATE_LIMIT' | 'RETRYABLE' | 'FATAL';

export class TelegramError extends Error {
  constructor(
    readonly kind: TelegramErrorKind,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'TelegramError';
  }
}

export interface TelegramSendOptions {
  parseMode?: 'HTML';
  disableWebPagePreview?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface TelegramChat {
  id: string;
  type: string;
  title_or_name: string;
}

export interface TelegramDetectOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function detectTelegramChats(
  botToken: string,
  options: TelegramDetectOptions = {},
): Promise<TelegramChat[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('telegram_timeout')), options.timeoutMs ?? 8_000);
  try {
    const response = await fetchImpl('https://api.telegram.org/bot' + botToken + '/getUpdates?limit=100', {
      method: 'GET',
      signal: controller.signal,
    });
    const body = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: unknown[];
    };
    if (!response.ok || body.ok === false) {
      if (response.status === 401 || response.status === 403) {
        throw new TelegramError('AUTH', 'Telegram authentication failed');
      }
      if (response.status >= 500) throw new TelegramError('RETRYABLE', 'Telegram service unavailable');
      throw new TelegramError('FATAL', 'Telegram request rejected');
    }

    const chats = new Map<string, TelegramChat>();
    for (const update of Array.isArray(body.result) ? body.result : []) {
      const chat = telegramChatFromUpdate(update);
      if (!chat || chats.has(chat.id)) continue;
      chats.set(chat.id, chat);
      if (chats.size >= 10) break;
    }
    return [...chats.values()];
  } catch (error) {
    if (error instanceof TelegramError) throw error;
    throw new TelegramError('RETRYABLE', 'Telegram network error');
  } finally {
    clearTimeout(timer);
  }
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
  options: TelegramSendOptions = {},
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('telegram_timeout')), options.timeoutMs ?? 8_000);
  try {
    const response = await fetchImpl('https://api.telegram.org/bot' + botToken + '/sendMessage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: options.parseMode ?? 'HTML',
        disable_web_page_preview: options.disableWebPagePreview ?? true,
      }),
      signal: controller.signal,
    });
    const body = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      parameters?: { retry_after?: number };
    };
    if (response.ok && body.ok !== false) return;
    if (response.status === 401 || response.status === 403) {
      throw new TelegramError('AUTH', 'Telegram authentication failed');
    }
    if (response.status === 429) {
      const seconds = body.parameters?.retry_after;
      throw new TelegramError(
        'RATE_LIMIT',
        'Telegram rate limited',
        typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(1_000, seconds * 1000) : 60_000,
      );
    }
    if (response.status >= 500) throw new TelegramError('RETRYABLE', 'Telegram service unavailable');
    throw new TelegramError('FATAL', 'Telegram request rejected');
  } catch (error) {
    if (error instanceof TelegramError) throw error;
    throw new TelegramError('RETRYABLE', 'Telegram network error');
  } finally {
    clearTimeout(timer);
  }
}

export function escapeTelegramHtml(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderNotificationText(
  type: string,
  aggregateId: string,
  payload: Record<string, unknown> = {},
): string {
  const safeId = escapeTelegramHtml(aggregateId);
  switch (type) {
    case 'worker.heartbeat_missed':
      return '⚠️ <b>Worker mất heartbeat</b>\nID: <code>' + safeId + '</code>';
    case 'worker.heartbeat_restored':
      return '✅ <b>Worker hoạt động lại</b>\nID: <code>' + safeId + '</code>';
    case 'connection.needs_reconnect':
      return '⚠️ <b>Kết nối Meta cần đăng nhập lại</b>\nID: <code>' + safeId + '</code>';
    case 'page.capability_changed':
      return 'ℹ️ <b>Quyền Facebook Page đã thay đổi</b>\nID: <code>' + safeId + '</code>';
    case 'media.disk_low':
      return '⚠️ <b>Dung lượng lưu trữ sắp đầy</b>\nID: <code>' + safeId + '</code>';
    case 'campaign.completed':
      return '✅ <b>Campaign đã hoàn tất</b>\nID: <code>' + safeId + '</code>';
    case 'publication.failed':
      return '❌ <b>Đăng bài thất bại</b>\nID: <code>' + safeId + '</code>';
    case 'publication.needs_review':
      return '⚠️ <b>Bài đăng cần kiểm tra</b>\nID: <code>' + safeId + '</code>';
    case 'publication.published':
      return '✅ <b>Đăng bài thành công</b>\nID: <code>' + safeId + '</code>';
    case 'jobs.failure_rate':
      return (
        '⚠️ <b>' +
        metric(payload.failed) +
        ' job ' +
        escapeTelegramHtml(textMetric(payload.kind, 'không rõ')) +
        ' lỗi trong 1 giờ qua</b>'
      );
    case 'outbox.backlog':
      return [
        '⚠️ <b>Outbox đang tồn đọng</b>',
        metric(payload.pending) + ' job quá hạn',
        'Cũ nhất: ' + metric(payload.oldest_minutes) + ' phút',
        'Loại nhiều nhất: <code>' + escapeTelegramHtml(textMetric(payload.top_kind, 'không rõ')) + '</code>',
      ].join('\n');
    case 'outbox.backlog_cleared':
      return '✅ <b>Outbox đã hết tồn đọng</b>';
    case 'media.disk_recovered':
      return '✅ <b>Dung lượng lưu trữ đã phục hồi</b>';
    case 'digest.daily':
      return [
        '📊 <b>Báo cáo ngày ' + escapeTelegramHtml(textMetric(payload.date, 'hôm nay')) + '</b>',
        '• Đăng thành công: <b>' + metric(payload.published) + '</b>',
        '• Đăng thất bại: <b>' + metric(payload.failed) + '</b>',
        '• Cần kiểm tra: <b>' + metric(payload.needs_review) + '</b>',
        '• Campaign hoàn tất: <b>' + metric(payload.campaigns_completed) + '</b>',
        '• Kết nối cần đăng nhập lại: <b>' + metric(payload.connections_needs_reconnect) + '</b>',
        '• Job lỗi: <b>' + metric(payload.jobs_failed) + '</b>',
      ].join('\n');
    case 'digest.weekly':
      return [
        '📈 <b>Báo cáo tuần ' + escapeTelegramHtml(textMetric(payload.iso_week, 'gần nhất')) + '</b>',
        '• Tổng followers: <b>' +
          metric(payload.total_followers) +
          '</b> (' +
          percentMetric(payload.followers_delta_pct) +
          ')',
        '• Bài đăng thành công: <b>' + metric(payload.publications_published) + '</b>',
        '• Bài đăng thất bại: <b>' + metric(payload.publications_failed) + '</b>',
        '• Page cần kết nối lại: <b>' + metric(payload.pages_needs_reconnect) + '</b>',
        ...renderWeeklyRanking('⬆️ Tăng nhiều nhất', payload.top_up),
        ...renderWeeklyRanking('⬇️ Giảm nhiều nhất', payload.top_down),
      ].join('\n');
    case 'meta.version_warning':
      return [
        '⚠️ <b>Phiên bản Graph API sắp hết hạn</b>',
        'Phiên bản đang dùng: <code>' +
          escapeTelegramHtml(textMetric(payload.configured_version, safeId)) +
          '</code>',
        'Ngày hết hạn: <b>' + escapeTelegramHtml(textMetric(payload.expires_at, 'không rõ')) + '</b>',
        'Còn lại: <b>' + metric(payload.days_remaining) + '</b> ngày',
      ].join('\n');
    default:
      return 'ℹ️ <b>' + escapeTelegramHtml(type) + '</b>\nID: <code>' + safeId + '</code>';
  }
}

function telegramChatFromUpdate(update: unknown): TelegramChat | null {
  if (!update || typeof update !== 'object') return null;
  const value = update as Record<string, unknown>;
  const message =
    (value.message && typeof value.message === 'object' ? value.message : null) ??
    (value.edited_message && typeof value.edited_message === 'object' ? value.edited_message : null) ??
    (value.channel_post && typeof value.channel_post === 'object' ? value.channel_post : null) ??
    (value.edited_channel_post && typeof value.edited_channel_post === 'object'
      ? value.edited_channel_post
      : null);
  if (!message) return null;
  const chat = (message as Record<string, unknown>).chat;
  if (!chat || typeof chat !== 'object') return null;
  const raw = chat as Record<string, unknown>;
  if ((typeof raw.id !== 'number' && typeof raw.id !== 'string') || typeof raw.type !== 'string') return null;
  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim()
      : [raw.first_name, raw.last_name]
          .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
          .map((part) => part.trim())
          .join(' ') ||
        (typeof raw.username === 'string' && raw.username.trim()
          ? '@' + raw.username.trim()
          : String(raw.id));
  return { id: String(raw.id), type: raw.type, title_or_name: title };
}

function metric(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(Math.trunc(value)) : '0';
}

function textMetric(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function percentMetric(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10) / 10;
  return (rounded > 0 ? '+' : '') + rounded.toFixed(1) + '%';
}

function renderWeeklyRanking(title: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) return [title + ': <i>không có</i>'];
  const items = value.slice(0, 3).flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    const name = textMetric(row.name, textMetric(row.page_id, 'Page'));
    return ['  • ' + escapeTelegramHtml(name) + ': <b>' + percentMetric(row.delta_pct) + '</b>'];
  });
  return items.length ? [title + ':', ...items] : [title + ': <i>không có</i>'];
}

export function notificationRetryDelayMs(attempt: number): number | null {
  const delays = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 60 * 60_000];
  return attempt >= 1 && attempt <= delays.length ? delays[attempt - 1]! : null;
}
