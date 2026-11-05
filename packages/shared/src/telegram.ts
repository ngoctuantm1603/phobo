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

export function renderNotificationText(type: string, aggregateId: string): string {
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
    default:
      return 'ℹ️ <b>' + escapeTelegramHtml(type) + '</b>\nID: <code>' + safeId + '</code>';
  }
}

export function notificationRetryDelayMs(attempt: number): number | null {
  const delays = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 60 * 60_000];
  return attempt >= 1 && attempt <= delays.length ? delays[attempt - 1]! : null;
}
