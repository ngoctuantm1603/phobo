import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';

export default function InviteAcceptScreen() {
  const { token = '' } = useParams();
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function accept(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/invitations/' + encodeURIComponent(token) + '/accept', {
        method: 'POST',
        body: JSON.stringify({
          ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
          ...(password ? { password } : {}),
        }),
      });
      await refresh();
      navigate('/', { replace: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không nhận được lời mời.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <form
        onSubmit={(event) => void accept(event)}
        className="w-full max-w-lg space-y-4 rounded-xl border bg-white p-8 shadow-sm"
      >
        <h1 className="text-2xl font-semibold">Nhận lời mời PhoBo</h1>
        <p className="text-sm text-slate-600">
          Nếu đã có tài khoản, bạn có thể để trống tên và mật khẩu. Nếu tạo tài khoản mới, nhập tên và mật
          khẩu ít nhất 10 ký tự.
        </p>
        {error && (
          <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        <label className="block text-sm">
          Tên hiển thị (tài khoản mới)
          <input
            className="mt-1 w-full rounded border p-2"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </label>
        <label className="block text-sm">
          Mật khẩu (tài khoản mới)
          <input
            className="mt-1 w-full rounded border p-2"
            type="password"
            minLength={10}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button
          type="submit"
          disabled={busy || !token}
          className="w-full rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
        >
          {busy ? 'Đang xử lý…' : 'Nhận lời mời'}
        </button>
        <Link className="block text-center text-sm underline" to="/login">
          Đăng nhập
        </Link>
      </form>
    </main>
  );
}
