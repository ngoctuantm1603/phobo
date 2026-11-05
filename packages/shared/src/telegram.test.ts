import { describe, expect, it, vi } from 'vitest';
import {
  TelegramError,
  escapeTelegramHtml,
  notificationRetryDelayMs,
  renderNotificationText,
  sendTelegramMessage,
} from './telegram.js';
import { redactString } from './redact.js';

describe('telegram', () => {
  it('escape HTML và render không chèn raw aggregate id', () => {
    expect(escapeTelegramHtml('<x&y>')).toBe('&lt;x&amp;y&gt;');
    expect(renderNotificationText('publication.failed', '<bad>')).toContain('&lt;bad&gt;');
  });

  it('redact token trong Telegram bot URL', () => {
    expect(redactString('https://api.telegram.org/bot123:SECRET/sendMessage')).toBe(
      'https://api.telegram.org/bot***/sendMessage',
    );
  });

  it('401/403 là AUTH, 429 lấy retry_after, 5xx retryable', async () => {
    const authFetch = vi.fn(async () => new Response('{}', { status: 401 }));
    await expect(
      sendTelegramMessage('token', 'chat', 'x', { fetchImpl: authFetch as typeof fetch }),
    ).rejects.toMatchObject({
      kind: 'AUTH',
    });

    const rateFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: false, parameters: { retry_after: 3 } }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await expect(
      sendTelegramMessage('token', 'chat', 'x', { fetchImpl: rateFetch as typeof fetch }),
    ).rejects.toMatchObject({
      kind: 'RATE_LIMIT',
      retryAfterMs: 3000,
    });

    const serverFetch = vi.fn(async () => new Response('{}', { status: 500 }));
    await expect(
      sendTelegramMessage('token', 'chat', 'x', { fetchImpl: serverFetch as typeof fetch }),
    ).rejects.toMatchObject({
      kind: 'RETRYABLE',
    });
  });

  it('backoff 1,5,15,60,60 phút rồi dừng', () => {
    expect([1, 2, 3, 4, 5, 6].map(notificationRetryDelayMs)).toEqual([
      60_000,
      300_000,
      900_000,
      3_600_000,
      3_600_000,
      null,
    ]);
  });

  it('giữ TelegramError khi fetch wrapper ném', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TelegramError('FATAL', 'bad');
    });
    await expect(
      sendTelegramMessage('token', 'chat', 'x', { fetchImpl: fetchImpl as typeof fetch }),
    ).rejects.toMatchObject({
      kind: 'FATAL',
    });
  });
});
