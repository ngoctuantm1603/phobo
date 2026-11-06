import { describe, expect, it, vi } from 'vitest';
import { NotificationChannelRepository, NotificationLogRepository } from '@phobo/database';
import { tenantContext } from '@phobo/shared';
import { NotificationsService } from './notifications.service.js';

describe('NotificationsService GET channel', () => {
  it('trả chatIdMasked từ DB mà không decrypt config', async () => {
    const row = {
      id: '33333333-3333-4333-8333-333333333333',
      organizationId: '11111111-1111-4111-8111-111111111111',
      kind: 'telegram',
      configEnc: 'enc:v1:must-not-open',
      chatIdMasked: '***6789',
      events: ['worker.heartbeat_missed'],
      enabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const get = vi.spyOn(NotificationChannelRepository.prototype, 'get').mockResolvedValue(row as never);
    const secrets = {
      open: vi.fn(() => {
        throw new Error('GET must not decrypt');
      }),
    };
    const service = new NotificationsService({ record: vi.fn() } as never, secrets as never);
    try {
      await expect(
        service.getTelegram(tenantContext(row.organizationId, '22222222-2222-4222-8222-222222222222')),
      ).resolves.toMatchObject({ data: { id: row.id, chatIdMasked: '***6789' } });
      expect(secrets.open).not.toHaveBeenCalled();
    } finally {
      get.mockRestore();
    }
  });

  it('detect-chat trả chat đã chuẩn hóa và audit không chứa token/chat id đầy đủ', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const ctx = tenantContext(orgId, '22222222-2222-4222-8222-222222222222');
    const get = vi.spyOn(NotificationChannelRepository.prototype, 'get').mockResolvedValue(null);
    const audit = { record: vi.fn().mockResolvedValue(undefined) };
    const service = new NotificationsService(audit as never, {} as never);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            result: [
              {
                update_id: 1,
                message: { text: 'không lưu', chat: { id: -100123456789, type: 'group', title: 'Ops' } },
              },
              { update_id: 2, message: { chat: { id: 12345, type: 'private', first_name: 'An' } } },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        service.detectTelegramChat(ctx, { botToken: '123456:SECRET_TOKEN' }, {} as never),
      ).resolves.toEqual({
        chats: [
          { id: '-100123456789', type: 'group', title_or_name: 'Ops' },
          { id: '12345', type: 'private', title_or_name: 'An' },
        ],
      });
      const auditInput = audit.record.mock.calls[0]?.[2];
      expect(JSON.stringify(auditInput)).not.toContain('SECRET_TOKEN');
      expect(JSON.stringify(auditInput)).not.toContain('-100123456789');
      expect(audit.record).toHaveBeenCalledWith(
        ctx,
        'notification.detect_chat',
        expect.objectContaining({ payload: { chatCount: 2 } }),
        expect.anything(),
      );
    } finally {
      vi.unstubAllGlobals();
      get.mockRestore();
    }
  });

  it('detect-chat map token sai sang TELEGRAM_TOKEN_INVALID 422', async () => {
    const ctx = tenantContext('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
    const get = vi.spyOn(NotificationChannelRepository.prototype, 'get').mockResolvedValue(null);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 401 })),
    );
    const service = new NotificationsService({ record: vi.fn() } as never, {} as never);
    try {
      await expect(
        service.detectTelegramChat(ctx, { botToken: 'bad-token' }, {} as never),
      ).rejects.toMatchObject({
        code: 'TELEGRAM_TOKEN_INVALID',
        status: 422,
      });
    } finally {
      vi.unstubAllGlobals();
      get.mockRestore();
    }
  });

  it('retry notification lỗi qua repository và ghi audit', async () => {
    const ctx = tenantContext('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
    const retry = vi.spyOn(NotificationLogRepository.prototype, 'retryFailedDelivery').mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333333',
      eventId: '44444444-4444-4444-8444-444444444444',
    } as never);
    const audit = { record: vi.fn().mockResolvedValue(undefined) };
    const service = new NotificationsService(audit as never, {} as never);
    try {
      await expect(
        service.retryLog(ctx, '33333333-3333-4333-8333-333333333333', {} as never),
      ).resolves.toEqual({ ok: true });
      expect(retry).toHaveBeenCalledWith('33333333-3333-4333-8333-333333333333', expect.any(Date));
      expect(audit.record).toHaveBeenCalledWith(
        ctx,
        'notification.retry',
        expect.objectContaining({
          targetId: '33333333-3333-4333-8333-333333333333',
          payload: {
            logId: '33333333-3333-4333-8333-333333333333',
            eventId: '44444444-4444-4444-8444-444444444444',
          },
        }),
        expect.anything(),
      );
    } finally {
      retry.mockRestore();
    }
  });
});
