import { describe, expect, it } from 'vitest';
import { isRole, maskEmail, SLUG_RE } from './org.utils.js';

describe('ORG utils', () => {
  it('mask email không lộ local part', () => {
    expect(maskEmail('Alice.Example@Example.com')).toBe('a***@example.com');
  });

  it('slug chỉ nhận lowercase kebab', () => {
    expect(SLUG_RE.test('ribeto-japan')).toBe(true);
    expect(SLUG_RE.test('Ribeto Japan')).toBe(false);
  });

  it('validate role theo shared matrix', () => {
    expect(isRole('owner')).toBe(true);
    expect(isRole('viewer')).toBe(true);
    expect(isRole('superadmin')).toBe(false);
  });
});
