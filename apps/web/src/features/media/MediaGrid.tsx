import { formatDateTime } from '../../lib/format';
import type { MediaRow } from './MediaScreen';

export function MediaFilters({
  kind,
  status,
  onKindChange,
  onStatusChange,
  kindLocked = false,
}: {
  kind: string;
  status: string;
  onKindChange: (value: string) => void;
  onStatusChange: (value: string) => void;
  kindLocked?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-3">
      <label className="text-sm">
        Loại file{' '}
        <select
          aria-label="Lọc loại media"
          disabled={kindLocked}
          className="ml-2 rounded border p-2"
          value={kind}
          onChange={(event) => onKindChange(event.target.value)}
        >
          <option value="">Tất cả</option>
          <option value="image">Ảnh</option>
          <option value="video">Video</option>
        </select>
      </label>
      <label className="text-sm">
        Trạng thái{' '}
        <select
          aria-label="Lọc trạng thái"
          className="ml-2 rounded border p-2"
          value={status}
          onChange={(event) => onStatusChange(event.target.value)}
        >
          <option value="">Tất cả</option>
          <option value="ready">Đã sẵn sàng</option>
          <option value="processing">Đang xử lý</option>
          <option value="invalid">Không hợp lệ</option>
        </select>
      </label>
    </div>
  );
}

export function MediaGrid({
  rows,
  selected = [],
  onSelect,
  onDelete,
  deletingId,
  showCreatedAt = false,
  emptyMessage = 'Không có file phù hợp.',
}: {
  rows: MediaRow[];
  selected?: string[];
  onSelect?: (row: MediaRow) => void;
  onDelete?: (row: MediaRow) => void;
  deletingId?: string | null;
  showCreatedAt?: boolean;
  emptyMessage?: string;
}) {
  if (!rows.length) return <p className="p-3 text-sm text-slate-500">{emptyMessage}</p>;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {rows.map((row) => {
        const selectedNow = selected.includes(row.id);
        const body = (
          <>
            <div className="aspect-video overflow-hidden rounded bg-slate-100">
              {row.kind === 'image' && row.has_thumbnail ? (
                <img
                  className="h-full w-full object-cover"
                  loading="lazy"
                  alt={row.original_name}
                  src={`/api/v1/media/${encodeURIComponent(row.id)}/thumbnail`}
                />
              ) : row.kind === 'video' ? (
                <video
                  className="h-full w-full bg-black object-contain"
                  preload="metadata"
                  src={`/api/v1/media/${encodeURIComponent(row.id)}/file`}
                />
              ) : (
                <div className="flex h-full items-center justify-center px-3 text-center text-xs text-slate-500">
                  {row.status === 'invalid' ? 'Ảnh không hợp lệ' : 'Chưa có thumbnail'}
                </div>
              )}
            </div>
            <p className="mt-2 truncate text-sm font-medium" title={row.original_name}>
              {row.original_name}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {formatMediaBytes(row.size_bytes)}
              {row.width && row.height ? ` · ${row.width}×${row.height}` : ''}
              {row.duration_ms ? ` · ${formatDuration(row.duration_ms)}` : ''}
            </p>
            <p className="mt-1 text-xs text-slate-500">{mediaStatusLabel(row.status)}</p>
            {showCreatedAt && (
              <p className="mt-1 text-xs text-slate-400" title={row.created_at}>
                {formatDateTime(row.created_at)}
              </p>
            )}
          </>
        );
        return (
          <article
            key={row.id}
            className={`overflow-hidden rounded-lg border bg-white p-2 shadow-sm ${selectedNow ? 'border-blue-700 ring-2 ring-blue-600' : 'border-slate-200'}`}
          >
            {onSelect ? (
              <button
                type="button"
                className="w-full text-left"
                disabled={row.status !== 'ready'}
                aria-pressed={selectedNow}
                aria-label={`${selectedNow ? 'Bỏ chọn' : 'Chọn'} ${row.original_name}`}
                onClick={() => onSelect(row)}
              >
                {body}
              </button>
            ) : (
              body
            )}
            {onDelete && (
              <div className="mt-3 flex items-center justify-between gap-3 border-t pt-2">
                <a
                  className="text-xs underline"
                  href={`/api/v1/media/${encodeURIComponent(row.id)}/file`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Mở file
                </a>
                <button
                  type="button"
                  className="rounded border px-2 py-1 text-xs text-red-700 disabled:opacity-50"
                  disabled={deletingId === row.id}
                  onClick={() => onDelete(row)}
                >
                  {deletingId === row.id ? 'Đang xóa…' : 'Xóa'}
                </button>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

export function formatMediaBytes(value: string | number): string {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 10 || unit === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

export function formatDuration(value: number): string {
  const totalSeconds = Math.max(0, Math.round(value / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function mediaStatusLabel(status: MediaRow['status']): string {
  if (status === 'ready') return 'Đã sẵn sàng';
  if (status === 'processing') return 'Đang xử lý';
  return 'Không hợp lệ';
}
