import { describe, expect, it } from 'vitest';
import { buildFacebookPageWhere } from './facebook-page.repository.js';

describe('buildFacebookPageWhere', () => {
  it('ghép group/tag/brand/status/q và allowed ids trước pagination', () => {
    expect(
      buildFacebookPageWhere({
        cursor: 'p10',
        ids: ['p11', 'p12'],
        status: 'active',
        groupId: 'g1',
        tagId: 't1',
        brandId: 'b1',
        q: 'Ribeto',
      }),
    ).toEqual({
      id: { in: ['p11', 'p12'], gt: 'p10' },
      status: 'active',
      groupMembers: { some: { pageGroupId: 'g1' } },
      tagLinks: { some: { pageTagId: 't1' } },
      brandId: 'b1',
      OR: [
        { name: { contains: 'Ribeto', mode: 'insensitive' } },
        { providerPageId: { contains: 'Ribeto', mode: 'insensitive' } },
      ],
      archivedAt: null,
    });
  });
});
