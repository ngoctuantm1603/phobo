import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FacebookPageRepository,
  IdempotencyKeyRepository,
  PageGrantRepository,
  PublicationRepository,
} from '@phobo/database';
import { tenantContext } from '@phobo/shared';
import type { RequestActor } from '../auth/auth.types.js';
import { PublicationService } from './publications.service.js';

const ctx = tenantContext('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
const owner: RequestActor = {
  userId: '22222222-2222-4222-8222-222222222222',
  membershipId: '33333333-3333-4333-8333-333333333333',
  role: 'owner',
};

afterEach(() => vi.restoreAllMocks());

describe('PublicationService', () => {
  it('trả VALIDATION khi video không có đúng một media ready', async () => {
    const content = {
      resolveForPage: vi.fn().mockResolvedValue({
        versionId: '44444444-4444-4444-8444-444444444444',
        approvalId: '55555555-5555-4555-8555-555555555555',
        contentType: 'video',
        body: 'video',
        link: null,
        media: [],
        seedComments: [],
      }),
    };
    const service = new PublicationService(content as never, { record: vi.fn() } as never);

    await expect(
      service.createFrozen(ctx, {
        pageId: '66666666-6666-4666-8666-666666666666',
        contentItemId: '77777777-7777-4777-8777-777777777777',
        scheduledAt: new Date(Date.now() + 120_000),
        actor: owner,
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      status: 422,
      details: { fields: [{ field: 'media' }] },
    });
    expect(content.resolveForPage).toHaveBeenCalledOnce();
  });

  it('trả VALIDATION khi reel dài hơn 90 giây', async () => {
    const content = {
      resolveForPage: vi.fn().mockResolvedValue({
        versionId: '44444444-4444-4444-8444-444444444444',
        approvalId: '55555555-5555-4555-8555-555555555555',
        contentType: 'reel',
        body: 'reel',
        link: null,
        media: [
          {
            mediaId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            storageKey: 'org/reel.mp4',
            sha256: 'a'.repeat(64),
            kind: 'video',
            status: 'ready',
            durationMs: 120_000,
          },
        ],
        seedComments: [],
      }),
    };
    const service = new PublicationService(content as never, { record: vi.fn() } as never);

    await expect(
      service.createFrozen(ctx, {
        pageId: '66666666-6666-4666-8666-666666666666',
        contentItemId: '77777777-7777-4777-8777-777777777777',
        scheduledAt: new Date(Date.now() + 120_000),
        actor: owner,
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      status: 422,
      details: { fields: [{ field: 'media', message: 'Reel tối đa 90 giây' }] },
    });
  });

  it('GET đánh dấu provider_processing cho video published chưa có permalink', async () => {
    vi.spyOn(PublicationRepository.prototype, 'findById').mockResolvedValue({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      facebookPageId: '66666666-6666-4666-8666-666666666666',
      status: 'published',
      providerPermalink: null,
      renderedPayload: { content_type: 'video' },
    } as never);
    const service = new PublicationService({} as never, {} as never);

    await expect(
      service.get(ctx, owner, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ).resolves.toMatchObject({ data: { provider_processing: true } });
  });

  it('từ chối lịch dưới 1 phút trước khi resolve content', async () => {
    const content = { resolveForPage: vi.fn() };
    const service = new PublicationService(content as never, { record: vi.fn() } as never);

    await expect(
      service.createFrozen(ctx, {
        pageId: '66666666-6666-4666-8666-666666666666',
        contentItemId: '77777777-7777-4777-8777-777777777777',
        scheduledAt: new Date(Date.now() + 30_000),
        actor: owner,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION', status: 422 });
    expect(content.resolveForPage).not.toHaveBeenCalled();
  });

  it('replay Idempotency-Key còn hạn trước validation scheduled_at', async () => {
    const scheduledAt = new Date('2026-11-05T00:00:00.000Z');
    const input = {
      pageId: '66666666-6666-4666-8666-666666666666',
      contentItemId: '77777777-7777-4777-8777-777777777777',
      scheduledAt,
      timezone: 'Asia/Ho_Chi_Minh',
      actor: owner,
      idempotencyKey: '88888888-8888-4888-8888-888888888888',
    };
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          page_id: input.pageId,
          content_item_id: input.contentItemId,
          scheduled_at: scheduledAt.toISOString(),
          timezone: input.timezone,
          campaign_id: null,
          generation_id: null,
        }),
        'utf8',
      )
      .digest('hex');
    const replay = { data: { id: '99999999-9999-4999-8999-999999999999', status: 'scheduled' } };
    vi.spyOn(IdempotencyKeyRepository.prototype, 'findActive').mockResolvedValue({
      requestHash,
      completedAt: new Date(),
      responseBody: replay,
    } as never);
    vi.spyOn(FacebookPageRepository.prototype, 'findById').mockResolvedValue({ id: input.pageId } as never);
    const content = { resolveForPage: vi.fn() };
    const service = new PublicationService(content as never, { record: vi.fn() } as never);

    await expect(service.createFrozen(ctx, input)).resolves.toEqual(replay);
    expect(content.resolveForPage).not.toHaveBeenCalled();
  });

  it('lọc collection theo grant view của actor', async () => {
    const pageAllowed = '88888888-8888-4888-8888-888888888888';
    const pageHidden = '99999999-9999-4999-8999-999999999999';
    const viewer: RequestActor = {
      userId: owner.userId,
      membershipId: owner.membershipId,
      role: 'viewer',
    };
    vi.spyOn(PageGrantRepository.prototype, 'mapForUser').mockResolvedValue(
      new Map([[pageAllowed, new Set(['view'] as const)]]) as never,
    );
    vi.spyOn(PublicationRepository.prototype, 'list')
      .mockResolvedValueOnce({
        data: [
          { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', facebookPageId: pageAllowed },
          { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', facebookPageId: pageHidden },
        ],
        nextCursor: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      } as never)
      .mockResolvedValueOnce({ data: [], nextCursor: null } as never);
    const service = new PublicationService({} as never, {} as never);

    const result = await service.list(ctx, viewer, {});

    expect(result.data).toHaveLength(1);
    expect(result.data[0]!.facebookPageId).toBe(pageAllowed);
    expect(result.next_cursor).toBeNull();
  });
});
