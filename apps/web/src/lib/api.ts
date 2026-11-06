export interface ApiErrorBody {
  error?: { code?: string; message?: string; details?: unknown };
}

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function csrfToken(): string | null {
  const match = document.cookie.split('; ').find((part) => part.startsWith('phobo_csrf='));
  return match ? decodeURIComponent(match.slice('phobo_csrf='.length)) : null;
}

export function authRedirect(status: number, pathname: string, code?: string, search = ''): string | null {
  if (
    status === 401 &&
    !pathname.startsWith('/login') &&
    !pathname.startsWith('/auth/mfa') &&
    !pathname.startsWith('/invite/')
  ) {
    return `/login?returnTo=${encodeURIComponent(pathname + search)}`;
  }
  if (status === 403 && code === 'MFA_REQUIRED' && pathname !== '/auth/mfa/setup') {
    return '/auth/mfa/setup';
  }
  return null;
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const token = csrfToken();
    if (token) headers.set('X-CSRF-Token', token);
    if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
  }
  const response = await fetch(input, {
    ...init,
    method,
    credentials: 'include',
    headers,
  });
  const currentPath = location.pathname;
  const code =
    response.status === 403
      ? (
          (await response
            .clone()
            .json()
            .catch(() => ({}))) as ApiErrorBody
        ).error?.code
      : undefined;
  const redirect = authRedirect(response.status, currentPath, code, location.search);
  if (redirect) location.assign(redirect);
  if (response.status === 429) {
    window.dispatchEvent(
      new CustomEvent('phobo:toast', { detail: 'Thao tác quá nhanh, vui lòng thử lại sau.' }),
    );
  }
  return response;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await apiFetch(`/api/v1${path.startsWith('/') ? path : '/' + path}`, init);
  if (!response.ok) {
    const envelope = (await response.json().catch(() => ({}))) as ApiErrorBody;
    const error = new ApiError(
      envelope.error?.code ?? 'HTTP_ERROR',
      response.status,
      envelope.error?.message ?? `Yêu cầu thất bại (${response.status})`,
      envelope.error?.details,
    );
    throw error;
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
