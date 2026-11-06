import { api, apiFetch, ApiError } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import * as QRCode from 'qrcode';
import { ConfirmDialog } from '../../components/ui';
import { showToast } from '../../components/Toast';

interface ApiErrorBody {
  error?: { code?: string; message?: string };
}

interface AuthMeResponse {
  user: { id: string; email: string; displayName: string };
  role: string;
  mfa_enabled?: boolean;
  mfa_required?: boolean;
}

interface MfaSetupResponse {
  otpauth_uri: string;
  secret_base32: string;
}

interface SessionRow {
  id: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  mfaVerifiedAt?: string | null;
}

const PASSWORD_CHANGE_PATH = '/auth/' + 'password/change';

async function postPasswordChange(body: Record<string, string>) {
  return api<{ password_changed: boolean; revoked_sessions: number }>(PASSWORD_CHANGE_PATH, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function AuthMfaChallengeScreen() {
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const response = await apiFetch('/api/v1/auth/mfa/challenge', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: normalizeCode(code) }),
      });
      const body = (await response.json()) as ApiErrorBody;
      if (!response.ok) {
        setMessage(body.error?.message ?? 'Mã xác thực không hợp lệ.');
        return;
      }
      window.location.replace('/');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPageShell
      title="Xác thực hai bước"
      subtitle="Nhập mã 6 số từ ứng dụng xác thực để hoàn tất đăng nhập."
    >
      <form className="mt-6 space-y-4" onSubmit={submit}>
        <CodeField value={code} onChange={setCode} autoFocus />
        {message && <p className="text-sm text-red-600">{message}</p>}
        <button
          className="w-full rounded border px-4 py-2 font-medium"
          type="submit"
          disabled={busy || code.length < 6}
        >
          {busy ? 'Đang xác thực…' : 'Xác nhận'}
        </button>
      </form>
      <p className="mt-4 text-center text-xs text-slate-500">Mã đăng nhập này hết hạn sau 5 phút.</p>
    </AuthPageShell>
  );
}

export function AuthMfaSetupScreen() {
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [setup, setSetup] = useState<MfaSetupResponse | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadMe();
  }, []);

  async function loadMe() {
    const response = await apiFetch('/api/v1/auth/me', { credentials: 'include' });
    if (!response.ok) {
      window.location.replace('/');
      return;
    }
    const body = (await response.json()) as AuthMeResponse;
    setMe(body);
    if (body.mfa_enabled) window.location.replace('/');
  }

  async function startSetup() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await apiFetch('/api/v1/auth/mfa/setup', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-csrf-token': readCookie('phobo_csrf') ?? '' },
      });
      const body = (await response.json()) as Partial<MfaSetupResponse> & ApiErrorBody;
      if (!response.ok || !body.otpauth_uri || !body.secret_base32) {
        setMessage(body.error?.message ?? 'Không tạo được mã thiết lập MFA.');
        return;
      }
      const next = { otpauth_uri: body.otpauth_uri, secret_base32: body.secret_base32 };
      setSetup(next);
      setQrDataUrl(
        await QRCode.toDataURL(next.otpauth_uri, {
          errorCorrectionLevel: 'M',
          margin: 2,
          width: 256,
        }),
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không tạo được mã QR.');
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const response = await apiFetch('/api/v1/auth/mfa/verify', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': readCookie('phobo_csrf') ?? '',
        },
        body: JSON.stringify({ code: normalizeCode(code) }),
      });
      const body = (await response.json()) as ApiErrorBody;
      if (!response.ok) {
        setMessage(body.error?.message ?? 'Mã xác thực không hợp lệ.');
        return;
      }
      window.location.replace('/');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPageShell
      title="Thiết lập MFA"
      subtitle="Dùng ứng dụng xác thực hỗ trợ TOTP như Google Authenticator, 1Password hoặc Authy."
    >
      {me?.mfa_required && (
        <div className="mt-5 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Tài khoản Owner/Admin bắt buộc bật MFA.
        </div>
      )}

      {!setup ? (
        <button
          className="mt-6 w-full rounded border px-4 py-2 font-medium"
          type="button"
          disabled={busy}
          onClick={() => void startSetup()}
        >
          {busy ? 'Đang tạo…' : 'Tạo mã thiết lập'}
        </button>
      ) : (
        <>
          <div className="mt-6 flex justify-center rounded-lg border bg-white p-4">
            {qrDataUrl ? (
              <img src={qrDataUrl} width={256} height={256} alt="Mã QR thiết lập MFA" />
            ) : (
              <span>Đang tạo QR…</span>
            )}
          </div>
          <div className="mt-4 rounded-lg bg-slate-100 p-3">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Mã nhập tay</div>
            <code className="mt-1 block break-all text-sm font-semibold tracking-wide">
              {setup.secret_base32}
            </code>
          </div>
          <form className="mt-5 space-y-4" onSubmit={verify}>
            <CodeField value={code} onChange={setCode} />
            <button
              className="w-full rounded border px-4 py-2 font-medium"
              type="submit"
              disabled={busy || code.length < 6}
            >
              {busy ? 'Đang xác nhận…' : 'Bật MFA'}
            </button>
          </form>
        </>
      )}
      {message && <p className="mt-4 text-sm text-red-600">{message}</p>}
    </AuthPageShell>
  );
}

export function AuthSessionsScreen() {
  const [rows, setRows] = useState<SessionRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<SessionRow | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [nextPassword, setNextPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);

  useEffect(() => {
    void loadSessions();
  }, []);

  async function loadSessions() {
    setMessage(null);
    const response = await apiFetch('/api/v1/auth/sessions', { credentials: 'include' });
    if (!response.ok) {
      setMessage(
        response.status === 401 ? 'Cần đăng nhập để xem các phiên.' : 'Không tải được danh sách phiên.',
      );
      return;
    }
    setRows((await response.json()) as SessionRow[]);
  }

  async function revoke(id: string) {
    setBusyId(id);
    setMessage(null);
    try {
      const response = await apiFetch(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-csrf-token': readCookie('phobo_csrf') ?? '' },
      });
      const body = (await response.json()) as ApiErrorBody;
      if (!response.ok) {
        const failure = body.error?.message ?? 'Không thu hồi được phiên.';
        setMessage(failure);
        showToast(failure, 'error');
        return;
      }
      showToast('Đã thu hồi phiên đăng nhập.', 'success');
      await loadSessions();
    } finally {
      setBusyId(null);
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordMessage(null);
    if (nextPassword.length < 12) {
      setPasswordMessage('Mật khẩu mới phải có ít nhất 12 ký tự.');
      return;
    }
    if (nextPassword !== confirmPassword) {
      setPasswordMessage('Xác nhận mật khẩu mới chưa khớp.');
      return;
    }
    setPasswordBusy(true);
    try {
      const result = await postPasswordChange({ currentPassword, nextPassword });
      const success = `Đã đổi mật khẩu và thu hồi ${result.revoked_sessions} phiên khác.`;
      setCurrentPassword('');
      setNextPassword('');
      setConfirmPassword('');
      setPasswordMessage(success);
      showToast(success, 'success');
      await loadSessions();
    } catch (error) {
      const failure = error instanceof ApiError ? error.message : 'Không đổi được mật khẩu.';
      setPasswordMessage(failure);
      showToast(failure, 'error');
    } finally {
      setPasswordBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-5xl">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Phiên đăng nhập</h1>
            <p className="mt-1 text-slate-600">
              Kiểm tra phiên nào đã hoàn tất xác thực MFA và thu hồi phiên khi cần.
            </p>
          </div>
          <a className="text-sm underline" href="/">
            Về trang chính
          </a>
        </div>
        {message && <p className="mt-4 text-sm text-red-600">{message}</p>}
        <section className="mt-6 rounded-lg border bg-white p-4" aria-label="Đổi mật khẩu">
          <h2 className="font-semibold">Đổi mật khẩu</h2>
          <p className="mt-1 text-sm text-slate-600">
            Mật khẩu mới cần ít nhất 12 ký tự. Sau khi đổi, các phiên đăng nhập khác sẽ bị thu hồi.
          </p>
          <form className="mt-4 grid gap-3 sm:grid-cols-3" onSubmit={changePassword}>
            <label className="text-sm font-medium">
              Mật khẩu hiện tại
              <input
                className="mt-1 w-full rounded border p-2"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                required
              />
            </label>
            <label className="text-sm font-medium">
              Mật khẩu mới
              <input
                className="mt-1 w-full rounded border p-2"
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={nextPassword}
                onChange={(event) => setNextPassword(event.target.value)}
                required
              />
            </label>
            <label className="text-sm font-medium">
              Xác nhận mật khẩu mới
              <input
                className="mt-1 w-full rounded border p-2"
                type="password"
                autoComplete="new-password"
                minLength={12}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                required
              />
            </label>
            <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
              <button
                className="rounded border px-4 py-2 text-sm font-medium"
                type="submit"
                disabled={passwordBusy}
              >
                {passwordBusy ? 'Đang đổi…' : 'Đổi mật khẩu'}
              </button>
              {passwordMessage && <p className="text-sm text-slate-700">{passwordMessage}</p>}
            </div>
          </form>
        </section>
        <div className="mt-6 overflow-x-auto rounded-lg border bg-white">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="p-3">Thiết bị</th>
                <th className="p-3">IP</th>
                <th className="p-3">Xác thực</th>
                <th className="p-3">Hoạt động gần nhất</th>
                <th className="p-3">Hết hạn</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr className="border-b align-top" key={row.id}>
                  <td className="max-w-sm p-3 break-words">{row.userAgent ?? 'Không rõ thiết bị'}</td>
                  <td className="p-3 font-mono text-xs">{row.ip ?? '—'}</td>
                  <td className="p-3">
                    {row.mfaVerifiedAt ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-800">
                        MFA
                      </span>
                    ) : (
                      <span className="text-xs text-slate-500">Mật khẩu</span>
                    )}
                  </td>
                  <td className="p-3 whitespace-nowrap" title={row.lastSeenAt}>
                    {formatDateTime(row.lastSeenAt)}
                  </td>
                  <td className="p-3 whitespace-nowrap" title={row.expiresAt}>
                    {formatDateTime(row.expiresAt)}
                  </td>
                  <td className="p-3 text-right">
                    <button
                      className="rounded border px-3 py-1 text-xs"
                      type="button"
                      disabled={busyId === row.id}
                      onClick={() => setRevokeTarget(row)}
                    >
                      {busyId === row.id ? 'Đang thu hồi…' : 'Thu hồi'}
                    </button>
                  </td>
                </tr>
              ))}
              {!rows.length && !message && (
                <tr>
                  <td className="p-4 text-slate-500" colSpan={6}>
                    Không có phiên đang hoạt động.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <ConfirmDialog
          open={Boolean(revokeTarget)}
          title="Thu hồi phiên đăng nhập?"
          message={
            revokeTarget
              ? `Phiên ${revokeTarget.userAgent ?? 'không rõ thiết bị'} sẽ bị đăng xuất và phải xác thực lại.`
              : ''
          }
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => {
            const target = revokeTarget;
            setRevokeTarget(null);
            if (target) void revoke(target.id);
          }}
        />
      </div>
    </main>
  );
}

function AuthPageShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <main className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mx-auto mt-12 max-w-md rounded-xl border bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="mt-2 text-sm text-slate-600">{subtitle}</p>
        {children}
      </div>
    </main>
  );
}

function CodeField({
  value,
  onChange,
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <label className="block text-sm font-medium">
      Mã xác thực
      <input
        className="mt-1 w-full rounded border p-3 text-center font-mono text-xl tracking-[0.35em]"
        value={value}
        onChange={(event) => onChange(normalizeCode(event.target.value))}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        placeholder="000000"
        autoFocus={autoFocus}
        required
      />
    </label>
  );
}

function normalizeCode(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

function readCookie(name: string): string | null {
  const prefix = `${name}=`;
  const value = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return value ? decodeURIComponent(value.slice(prefix.length)) : null;
}
