import { describe, expect, it } from 'vitest';
import { addUniqueIds } from './PagesScreen';

describe('bulk Page group and tag membership', () => {
  it('preserves existing tag IDs', () =>
    expect(addUniqueIds(['tag-a'], ['tag-b'])).toEqual(['tag-a', 'tag-b']));
  it('does not duplicate assigned tags', () => expect(addUniqueIds(['tag-a'], ['tag-a'])).toEqual(['tag-a']));
  it('appends pages without removing existing group members', () =>
    expect(addUniqueIds(['page-a'], ['page-b'])).toEqual(['page-a', 'page-b']));
  it('deduplicates repeated selected page IDs', () =>
    expect(addUniqueIds(['page-a'], ['page-a', 'page-b', 'page-b'])).toEqual(['page-a', 'page-b']));
});
