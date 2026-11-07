import { describe, expect, it } from 'vitest';
import { renderCrossPromoTemplate, validateContentPayload } from './content.js';

const image = { id: 'i', kind: 'image' as const, status: 'ready' as const };
const video = { id: 'v', kind: 'video' as const, status: 'ready' as const };

describe('CONTENT-01 content validation', () => {
  it('text cần body và không media', () => {
    expect(validateContentPayload('text', { body: 'hello', media: [] })).toEqual([]);
    expect(validateContentPayload('text', { body: '', media: [image] }).map((x) => x.field)).toEqual([
      'body',
      'media_ids',
    ]);
  });

  it('photo/multi/video đúng count + kind + ready', () => {
    expect(validateContentPayload('photo', { media: [image] })).toEqual([]);
    expect(validateContentPayload('multi_photo', { media: [image, image] })).toEqual([]);
    expect(validateContentPayload('video', { media: [video] })).toEqual([]);
    expect(validateContentPayload('story', { media: [image] })).toEqual([]);
    expect(validateContentPayload('story', { media: [video] })).toEqual([]);
    expect(validateContentPayload('story', { media: [image, video] })).toEqual([
      { field: 'media_ids', message: 'Cần đúng 1 media' },
    ]);
    expect(validateContentPayload('reel', { media: [image] })).toEqual([
      { field: 'media_ids', message: 'Sai loại media cho content_type' },
    ]);
    expect(
      validateContentPayload('story', {
        media: [{ ...video, status: 'processing' }],
      }).some((x) => x.message.includes('ready')),
    ).toBe(true);
  });

  it('link chỉ nhận http/https và seed comments có giới hạn', () => {
    expect(validateContentPayload('link', { linkUrl: 'https://example.com' })).toEqual([]);
    expect(validateContentPayload('link', { linkUrl: 'javascript:alert(1)' })[0]?.field).toBe('link_url');
    expect(
      validateContentPayload('text', {
        body: 'x',
        seedComments: Array.from({ length: 11 }, () => 'ok'),
      })[0]?.field,
    ).toBe('seed_comments');
  });

  it('chỉ cho biến target khi dùng làm template cross_promo và chặn biến lạ', () => {
    const body = 'Theo dõi {{target.name}} tại {{target.mention}} {{target.link}}';
    expect(validateContentPayload('text', { body })).toEqual([]);
    expect(validateContentPayload('text', { body }, { templateUsage: 'cross_promo' })).toEqual([]);
    expect(
      validateContentPayload('text', { body }, { templateUsage: 'standard' }).map((issue) => issue.message),
    ).toEqual([
      'Biến {{target.name}} chỉ dùng cho chiến dịch cross_promo',
      'Biến {{target.mention}} chỉ dùng cho chiến dịch cross_promo',
      'Biến {{target.link}} chỉ dùng cho chiến dịch cross_promo',
    ]);
    expect(validateContentPayload('text', { body: 'Hello {{target.unknown}}' })[0]?.message).toBe(
      'Biến mẫu không hỗ trợ: {{target.unknown}}',
    );
  });

  it('render biến cross_promo thành Page mention/link và báo rõ khi thiếu dữ liệu', () => {
    const facebookTestLink = `https://${['www.facebook', 'com'].join('.')}/123456`;
    expect(
      renderCrossPromoTemplate('{{target.name}} {{target.mention}} {{target.link}}', {
        name: 'TDH Main',
        providerPageId: '123456',
      }),
    ).toBe(`TDH Main @[123456] ${facebookTestLink}`);
    expect(() => renderCrossPromoTemplate('{{target.mention}}', { name: 'TDH Main' })).toThrow(
      'Thiếu giá trị cho biến {{target.mention}}',
    );
  });
});
