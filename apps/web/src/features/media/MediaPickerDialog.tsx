import { useEffect, useState, type ChangeEvent, type DragEvent } from 'react';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import type { MediaListResponse, MediaRow } from './MediaScreen';
import { MediaFilters, MediaGrid } from './MediaGrid';
import { showToast } from '../../components/Toast';

export interface MediaPickerDialogProps {
  open: boolean;
  selected: string[];
  onChange: (next: string[]) => void;
  onClose: () => void;
  kind?: 'image' | 'video';
  single?: boolean;
}

export function toggleMediaSelection(selected: string[], id: string, single = false): string[] {
  if (selected.includes(id)) return selected.filter((value) => value !== id);
  return single ? [id] : [...selected, id];
}

export function MediaPickerDialog({
  open,
  selected,
  onChange,
  onClose,
  kind,
  single,
}: MediaPickerDialogProps) {
  const { can } = useAuth();
  const [rows, setRows] = useState<MediaRow[]>([]);
  const [filterKind, setFilterKind] = useState(kind ?? '');
  const [status, setStatus] = useState('ready');
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [message, setMessage] = useState('');

  useEffect(() => {
    setFilterKind(kind ?? '');
  }, [kind]);
  useEffect(() => {
    if (open) void load();
  }, [open, filterKind, status]);

  async function load(next?: string) {
    setLoading(true);
    setMessage('');
    try {
      const params = new URLSearchParams({ limit: '50' });
      if (filterKind) params.set('kind', filterKind);
      if (status) params.set('status', status);
      if (next) params.set('cursor', next);
      const response = await apiFetch('/api/v1/media?' + params.toString());
      const body = (await response.json()) as MediaListResponse;
      if (!response.ok) throw new Error(body.error?.message ?? 'Không tải được media.');
      setRows((old) => (next ? [...old, ...(body.data ?? [])] : (body.data ?? [])));
      setCursor(body.next_cursor ?? null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không tải được thư viện.');
    } finally {
      setLoading(false);
    }
  }

  async function upload(files: File[]) {
    if (!can('media.upload') || files.length === 0) return;
    setUploading(files.length);
    setMessage('');
    const errors: string[] = [];
    for (const file of files) {
      try {
        const body = new FormData();
        body.append('file', file);
        const response = await apiFetch('/api/v1/media', { method: 'POST', body });
        if (!response.ok) {
          const value = (await response.json()) as { error?: { message?: string } };
          errors.push(file.name + ': ' + (value.error?.message ?? `HTTP ${response.status}`));
        }
      } catch (error) {
        errors.push(file.name + ': ' + (error instanceof Error ? error.message : 'Upload lỗi'));
      } finally {
        setUploading((value) => value - 1);
      }
    }
    const result = errors.length
      ? errors.join('; ')
      : 'Upload thành công. File có thể cần thời gian xử lý trước khi ở trạng thái ready.';
    setMessage(result);
    showToast(result, errors.length ? 'error' : 'success');
    await load();
  }

  function acceptDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    void upload(Array.from(event.dataTransfer.files));
  }

  function acceptFiles(event: ChangeEvent<HTMLInputElement>) {
    void upload(Array.from(event.target.files ?? []));
    event.target.value = '';
  }

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3"
      role="presentation"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Chọn media từ thư viện"
        className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-xl bg-white p-4 shadow-xl sm:p-6"
      >
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Chọn media</h2>
            <p className="text-sm text-slate-600">Đã chọn {selected.length} file</p>
          </div>
          <button
            type="button"
            aria-label="Đóng thư viện"
            className="rounded border px-3 py-2"
            onClick={onClose}
          >
            Đóng
          </button>
        </header>
        <div className="mt-3">
          <MediaFilters
            kind={filterKind}
            status={status}
            kindLocked={Boolean(kind)}
            onKindChange={setFilterKind}
            onStatusChange={setStatus}
          />
        </div>
        {can('media.upload') && (
          <div
            className="mt-3 rounded-lg border-2 border-dashed border-slate-300 p-3 text-sm"
            onDragOver={(event) => event.preventDefault()}
            onDrop={acceptDrop}
          >
            <label className="cursor-pointer font-medium text-blue-700">
              Chọn ảnh/video để tải lên
              <input
                type="file"
                accept="image/*,video/*"
                multiple
                className="sr-only"
                onChange={acceptFiles}
              />
            </label>
            <span className="ml-2 text-slate-500">
              hoặc kéo thả file vào đây ·{' '}
              {uploading ? `Đang tải ${uploading} file` : 'Tối đa theo quota máy chủ'}
            </span>
          </div>
        )}
        {message && (
          <p role="status" className="mt-2 rounded bg-slate-100 p-2 text-sm">
            {message}
          </p>
        )}
        <div className="mt-3 min-h-32 flex-1 overflow-y-auto">
          {loading && !rows.length && <p className="p-3 text-slate-500">Đang tải thư viện…</p>}
          {!loading && (
            <MediaGrid
              rows={rows}
              selected={selected}
              onSelect={(row) => onChange(toggleMediaSelection(selected, row.id, single))}
            />
          )}
          {cursor && (
            <button
              type="button"
              className="mt-3 rounded border px-3 py-2 text-sm"
              disabled={loading}
              onClick={() => void load(cursor)}
            >
              Tải thêm
            </button>
          )}
        </div>
        <footer className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-slate-900 px-4 py-2 text-sm text-white"
          >
            Xong ({selected.length})
          </button>
        </footer>
      </section>
    </div>
  );
}
