import { describe, expect, it, vi } from 'vitest';
import {
  TelegramError,
  detectTelegramChats,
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

  it('getUpdates lấy tối đa 10 chat duy nhất và không giữ nội dung message', async () => {
    const updates = Array.from({ length: 12 }, (_, index) => ({
      update_id: index + 1,
      message: {
        text: 'secret-body-' + index,
        chat: {
          id: -1000 - index,
          type: index % 2 ? 'group' : 'private',
          ...(index % 2 ? { title: 'Nhóm ' + index } : { first_name: 'User', last_name: String(index) }),
        },
      },
    }));
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, result: updates }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const chats = await detectTelegramChats('token', { fetchImpl: fetchImpl as typeof fetch });
    expect(chats).toHaveLength(10);
    expect(chats[0]).toEqual({ id: '-1000', type: 'private', title_or_name: 'User 0' });
    expect(JSON.stringify(chats)).not.toContain('secret-body');
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('/getUpdates?limit=100');
  });

  it('getUpdates 401 là AUTH', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 401 }));
    await expect(
      detectTelegramChats('bad-token', { fetchImpl: fetchImpl as typeof fetch }),
    ).rejects.toMatchObject({ kind: 'AUTH' });
  });

  it('không lộ bot token khi fetch getUpdates ném lỗi chứa URL', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network error https://api.telegram.org/bot123:ABC/getUpdates');
    });
    let caught: unknown;
    try {
      await detectTelegramChats('123:ABC', { fetchImpl: fetchImpl as typeof fetch });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TelegramError);
    expect((caught as Error).message).not.toContain('123:ABC');
  });

  it('render đủ 5 template NOTIF-02 và escape payload text', () => {
    expect(renderNotificationText('jobs.failure_rate', 'x', { kind: '<publish>', failed: 12 })).toContain(
      '12 job &lt;publish&gt; lỗi',
    );
    expect(
      renderNotificationText('outbox.backlog', 'x', {
        pending: 60,
        oldest_minutes: 14,
        top_kind: '<publish>',
      }),
    ).toContain('&lt;publish&gt;');
    expect(renderNotificationText('outbox.backlog_cleared', 'x')).toContain('hết tồn đọng');
    expect(renderNotificationText('media.disk_recovered', 'x')).toContain('đã phục hồi');
    const daily = renderNotificationText('digest.daily', 'x', {
      date: '<2026-11-06>',
      published: 2,
      failed: 1,
      needs_review: 3,
      campaigns_completed: 4,
      connections_needs_reconnect: 5,
      jobs_failed: 6,
    });
    expect(daily).toContain('&lt;2026-11-06&gt;');
    expect(daily).toContain('Đăng thành công: <b>2</b>');
    expect(daily.split('\n').length).toBeLessThanOrEqual(15);

    const weekly = renderNotificationText('digest.weekly', 'x', {
      iso_week: '2026-W44',
      total_followers: 12345,
      followers_delta_pct: 4.25,
      publications_published: 8,
      publications_failed: 2,
      pages_needs_reconnect: 1,
      top_up: [{ page_id: 'page-1', name: '<Page A>', delta_pct: 12.34 }],
      top_down: [{ page_id: 'page-2', name: 'Page B', delta_pct: -5.6 }],
      bot_token: '123:SHOULD_NEVER_RENDER',
    });
    expect(weekly).toContain('Báo cáo tuần 2026-W44');
    expect(weekly).toContain('Tổng followers: <b>12345</b> (+4.3%)');
    expect(weekly).toContain('&lt;Page A&gt;');
    expect(weekly).toContain('Page B: <b>-5.6%</b>');
    expect(weekly).not.toContain('SHOULD_NEVER_RENDER');
  });
});
