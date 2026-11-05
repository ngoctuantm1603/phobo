import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({
  getConfig: () => ({ REDIS_URL: undefined }),
}));

import { MetaStateStore } from './meta-state.store.js';

describe('META-01 MetaStateStore', () => {
  it('OAuth state dùng đúng một lần', async () => {
    const store = new MetaStateStore();
    await store.putOAuthState(
      'state-1',
      { organizationId: 'org-1', userId: 'user-1', expiresAt: Date.now() + 60_000 },
      60,
    );
    await expect(store.consumeOAuthState('state-1')).resolves.toMatchObject({
      organizationId: 'org-1',
      userId: 'user-1',
    });
    await expect(store.consumeOAuthState('state-1')).resolves.toBeNull();
  });

  it('available-pages cache tách theo connection/cursor và clear toàn connection', async () => {
    const store = new MetaStateStore();
    await store.setPageCache('conn-1', undefined, { data: [1] });
    await store.setPageCache('conn-1', 'cursor-2', { data: [2] });
    await store.setPageCache('conn-2', undefined, { data: [3] });
    await expect(store.getPageCache('conn-1')).resolves.toEqual({ data: [1] });
    await expect(store.getPageCache('conn-1', 'cursor-2')).resolves.toEqual({ data: [2] });
    await store.clearPageCache('conn-1');
    await expect(store.getPageCache('conn-1')).resolves.toBeNull();
    await expect(store.getPageCache('conn-1', 'cursor-2')).resolves.toBeNull();
    await expect(store.getPageCache('conn-2')).resolves.toEqual({ data: [3] });
  });
});
