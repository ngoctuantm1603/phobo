import { describe, expect, it, vi } from 'vitest';
import { NotificationChannelRepository } from '@phobo/database';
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
});
