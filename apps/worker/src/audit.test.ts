import { describe, expect, it, vi } from 'vitest';
import { AuditLogSystemRepository } from '@phobo/database';
import { AuditWriter } from './audit.js';

describe('AuditWriter', () => {
  it('dùng shared whitelist và actorType worker', async () => {
    const append = vi.spyOn(AuditLogSystemRepository.prototype, 'append').mockResolvedValue({} as never);
    try {
      await new AuditWriter().record('org-a', 'flag.update', {
        targetId: 'flag-a',
        payload: { key: 'feature.a', scope: 'global', from: false, to: true, password: 'x' },
        requestId: 'worker-rid',
      });
      expect(append).toHaveBeenCalledWith(
        'org-a',
        expect.objectContaining({
          actorType: 'worker',
          targetType: 'feature_flag',
          targetId: 'flag-a',
          payload: { key: 'feature.a', scope: 'global', from: false, to: true, _rid: 'worker-rid' },
        }),
      );
    } finally {
      append.mockRestore();
    }
  });
});
