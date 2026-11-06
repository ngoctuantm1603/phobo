import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, apiFetch, ApiError, authRedirect, csrfToken } from './api';

const result = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('web shared API client', () => {
  beforeEach(() => {
    document.cookie = 'phobo_csrf=token%2Fone; path=/';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.cookie = 'phobo_csrf=; Max-Age=0; path=/';
  });

  it('đọc cookie CSRF có URL encoding', () => {
    expect(csrfToken()).toBe('token/one');
  });

  it('gắn CSRF và credentials cho POST JSON', async () => {
    const fetcher = vi.fn().mockResolvedValue(result({ data: { id: 'a' } }));
    vi.stubGlobal('fetch', fetcher);
    await api('/content', { method: 'POST', body: JSON.stringify({ title: 'A' }) });
    const [url, options] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/content');
    expect(options.credentials).toBe('include');
    expect(new Headers(options.headers).get('X-CSRF-Token')).toBe('token/one');
    expect(new Headers(options.headers).get('Content-Type')).toBe('application/json');
  });

  it('không gắn CSRF cho GET', async () => {
    const fetcher = vi.fn().mockResolvedValue(result({ data: [] }));
    vi.stubGlobal('fetch', fetcher);
    await api('/pages');
    const options = fetcher.mock.calls[0]![1] as RequestInit;
    expect(new Headers(options.headers).has('X-CSRF-Token')).toBe(false);
    expect(options.method).toBe('GET');
  });

  it('không tự thêm Content-Type multipart', async () => {
    const fetcher = vi.fn().mockResolvedValue(result({ data: {} }));
    vi.stubGlobal('fetch', fetcher);
    const body = new FormData();
    body.append('file', new Blob(['a']), 'a.txt');
    await api('/media', { method: 'POST', body });
    expect(new Headers((fetcher.mock.calls[0]![1] as RequestInit).headers).has('Content-Type')).toBe(false);
  });

  it('đọc envelope error.code/status/details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        result(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Sai dữ liệu',
              details: { fields: { title: 'required' } },
            },
          },
          422,
        ),
      ),
    );
    await expect(api('/content')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'VALIDATION_ERROR',
      status: 422,
      message: 'Sai dữ liệu',
      details: { fields: { title: 'required' } },
    });
  });

  it('HTTP lỗi không có JSON vẫn thành ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bad gateway', { status: 502 })));
    await expect(api('/content')).rejects.toBeInstanceOf(ApiError);
  });

  it('204 trả undefined', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    expect(await api('/logout', { method: 'POST' })).toBeUndefined();
  });

  it('429 phát toast tiếng Việt', async () => {
    const listener = vi.fn();
    window.addEventListener('phobo:toast', listener);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(result({ error: { code: 'RATE_LIMIT' } }, 429)));
    await expect(apiFetch('/api/v1/test')).resolves.toHaveProperty('status', 429);
    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0]![0] as CustomEvent<string>).detail).toContain('thử lại sau');
    window.removeEventListener('phobo:toast', listener);
  });

  it('401 dẫn đến login và giữ returnTo', () => {
    expect(authRedirect(401, '/pages', undefined, '?status=active')).toBe(
      '/login?returnTo=%2Fpages%3Fstatus%3Dactive',
    );
  });

  it('không lặp redirect trên login hoặc MFA challenge', () => {
    expect(authRedirect(401, '/login')).toBeNull();
    expect(authRedirect(401, '/auth/mfa')).toBeNull();
  });

  it('403 MFA_REQUIRED dẫn đến thiết lập MFA', () => {
    expect(authRedirect(403, '/campaigns', 'MFA_REQUIRED')).toBe('/auth/mfa/setup');
  });

  it('403 thông thường không ép thiết lập MFA', () => {
    expect(authRedirect(403, '/admin', 'FORBIDDEN')).toBeNull();
  });
});
