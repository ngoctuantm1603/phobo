import { apiFetch } from '../../lib/api';
import { useEffect, useState, type ChangeEvent, type DragEvent } from 'react';
import { formatBytes, readCookie } from '../admin/AdminScreen';

export interface MediaRow {
  id: string;
  kind: 'image' | 'video';
  original_name: string;
  mime: string;
  size_bytes: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  status: 'processing' | 'ready' | 'invalid';
  has_thumbnail: boolean;
  created_at: string;
}

export interface MediaListResponse {
  data?: MediaRow[];
  next_cursor?: string | null;
  error?: { message?: string };
}

export function MediaScreen() {
  const [rows, setRows] = useState<MediaRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    void loadMedia();
  }, []);

  async function loadMedia(cursor?: string) {
    setError(null);
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    try {
      const response = await apiFetch(`/api/v1/media${query}`, { credentials: 'include' });
      const body = (await response.json()) as MediaListResponse;
      if (!response.ok) {
        setError(
          body.error?.message ??
            (response.status === 401 ? 'Cần đăng nhập trước khi mở kho media.' : 'Không tải được kho media.'),
        );
        return;
      }
      const data = body.data ?? [];
      setRows((current) => (cursor ? [...current, ...data] : data));
      setNextCursor(body.next_cursor ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không tải được kho media.');
    }
  }

  async function uploadFiles(files: File[]) {
    if (files.length === 0) return;
    const csrf = readCookie('phobo_csrf');
    if (!csrf) {
      setError('Thiếu CSRF token. Hãy đăng nhập lại rồi thử upload.');
      return;
    }

    setError(null);
    setMessage(null);
    setUploading(files.length);
    let uploaded = 0;
    let deduplicated = 0;
    const failures: string[] = [];

    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      try {
        const response = await apiFetch('/api/v1/media', {
          method: 'POST',
          credentials: 'include',
          headers: { 'x-csrf-token': csrf },
          body: form,
        });
        const body = (await response.json()) as {
          data?: MediaRow;
          deduplicated?: boolean;
          error?: { message?: string };
        };
        if (!response.ok) {
          failures.push(`${file.name}: ${body.error?.message ?? `Upload lỗi HTTP ${response.status}`}`);
        } else {
          uploaded += 1;
          if (body.deduplicated) deduplicated += 1;
        }
      } catch (caught) {
        failures.push(`${file.name}: ${caught instanceof Error ? caught.message : 'Upload thất bại'}`);
      } finally {
        setUploading((current) => Math.max(0, current - 1));
      }
    }

    if (uploaded > 0) {
      const duplicateNote = deduplicated > 0 ? ` (${deduplicated} file đã có sẵn)` : '';
      setMessage(`Đã xử lý ${uploaded}/${files.length} file${duplicateNote}.`);
      await loadMedia();
    }
    if (failures.length > 0) setError(failures.join(' · '));
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    void uploadFiles(files);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragActive(true);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    void uploadFiles(Array.from(event.dataTransfer.files));
  }

  async function deleteMedia(row: MediaRow) {
    if (!window.confirm(`Xóa ${row.original_name}?`)) return;
    const csrf = readCookie('phobo_csrf');
    if (!csrf) {
      setError('Thiếu CSRF token. Hãy đăng nhập lại rồi thử xóa.');
      return;
    }

    setDeletingId(row.id);
    setError(null);
    setMessage(null);
    try {
      const response = await apiFetch(`/api/v1/media/${encodeURIComponent(row.id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-csrf-token': csrf },
      });
      const body = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(body.error?.message ?? 'Không xóa được media.');
        return;
      }
      setRows((current) => current.filter((item) => item.id !== row.id));
      setMessage(`Đã xóa ${row.original_name}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Không xóa được media.');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Kho media</h1>
            <p className="mt-1 text-sm text-slate-600">
              Ảnh JPG/PNG/WebP/GIF tối đa 15 MB; video MP4/MOV tối đa 1 GB.
            </p>
          </div>
          <a className="text-sm underline" href="/">
            Về trang chính
          </a>
        </div>

        <div
          className={`mt-6 rounded-xl border-2 border-dashed bg-white p-8 text-center transition ${
            dragActive ? 'border-slate-700 bg-slate-100' : 'border-slate-300'
          }`}
          onDragEnter={(event) => {
            event.preventDefault();
            setDragActive(true);
          }}
          onDragOver={onDragOver}
          onDragLeave={(event) => {
            event.preventDefault();
            if (event.currentTarget === event.target) setDragActive(false);
          }}
          onDrop={onDrop}
        >
          <p className="font-medium">Kéo file vào đây để upload</p>
          <p className="mt-1 text-sm text-slate-500">
            Mỗi file được gửi riêng để đúng giới hạn một file/request.
          </p>
          <label className="mt-4 inline-block cursor-pointer rounded-lg border bg-white px-4 py-2 text-sm font-medium hover:bg-slate-50">
            {uploading > 0 ? `Đang upload, còn ${uploading} file` : 'Chọn file'}
            <input
              className="sr-only"
              type="file"
              multiple
              disabled={uploading > 0}
              accept=".jpg,.jpeg,.png,.webp,.gif,.mp4,.mov,image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime"
              onChange={onFileChange}
            />
          </label>
        </div>

        {message && (
          <p className="mt-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
            {message}
          </p>
        )}
        {error && (
          <p className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
        )}

        {rows.length === 0 && !error ? (
          <section className="mt-6 rounded-xl border bg-white p-8 text-center text-sm text-slate-500">
            Chưa có media nào trong organization này.
          </section>
        ) : (
          <section className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {rows.map((row) => (
              <article key={row.id} className="overflow-hidden rounded-xl border bg-white shadow-sm">
                <div className="aspect-square bg-slate-100">
                  {row.kind === 'image' && row.has_thumbnail ? (
                    <img
                      className="h-full w-full object-cover"
                      src={`/api/v1/media/${encodeURIComponent(row.id)}/thumbnail`}
                      alt={row.original_name}
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center px-4 text-center text-sm text-slate-500">
                      {row.kind === 'video'
                        ? `VIDEO · ${row.status === 'processing' ? 'đang xử lý' : row.mime}`
                        : row.status === 'invalid'
                          ? 'Ảnh không hợp lệ'
                          : 'Chưa có thumbnail'}
                    </div>
                  )}
                </div>
                <div className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium" title={row.original_name}>
                        {row.original_name}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {formatBytes(Number(row.size_bytes))}
                        {row.width && row.height ? ` · ${row.width}×${row.height}` : ''}
                        {row.duration_ms ? ` · ${formatDuration(row.duration_ms)}` : ''}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-1 text-xs ${mediaStatusClass(row.status)}`}
                    >
                      {row.status}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-slate-400">{new Date(row.created_at).toLocaleString()}</p>
                  <div className="mt-4 flex items-center justify-between gap-3">
                    <a
                      className="text-sm underline"
                      href={`/api/v1/media/${encodeURIComponent(row.id)}/file`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Mở file
                    </a>
                    <button
                      className="rounded border px-3 py-1.5 text-sm text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                      type="button"
                      disabled={deletingId === row.id}
                      onClick={() => void deleteMedia(row)}
                    >
                      {deletingId === row.id ? 'Đang xóa…' : 'Xóa'}
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </section>
        )}

        {nextCursor && (
          <div className="mt-6 text-center">
            <button
              className="rounded-lg border bg-white px-4 py-2 text-sm"
              type="button"
              onClick={() => void loadMedia(nextCursor)}
            >
              Tải thêm
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

export function mediaStatusClass(status: MediaRow['status']): string {
  if (status === 'ready') return 'bg-green-100 text-green-800';
  if (status === 'invalid') return 'bg-red-100 text-red-700';
  return 'bg-amber-100 text-amber-800';
}

export function formatDuration(value: number): string {
  const totalSeconds = Math.max(0, Math.round(value / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export default MediaScreen;
