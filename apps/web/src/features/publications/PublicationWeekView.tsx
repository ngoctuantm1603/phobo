import type { PublicationRow } from './PublicationsScreen';

export function mondayOf(value: Date): Date {
  const date = new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const daysBack = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - daysBack);
  return date;
}

export function weekDays(anchor: Date): Date[] {
  const monday = mondayOf(anchor);
  return Array.from({ length: 7 }, (_, offset) => {
    const day = new Date(monday);
    day.setDate(day.getDate() + offset);
    return day;
  });
}

export function publicationDayKey(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function publicationsByWeek(rows: PublicationRow[], anchor: Date): Map<string, PublicationRow[]> {
  const result = new Map(weekDays(anchor).map((day) => [publicationDayKey(day), [] as PublicationRow[]]));
  for (const item of rows) {
    const key = publicationDayKey(new Date(item.scheduledAt));
    result.get(key)?.push(item);
  }
  for (const records of result.values()) records.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  return result;
}

const COLOR: Record<string, string> = {
  scheduled: 'border-sky-200 bg-sky-50 text-sky-900',
  queued: 'border-indigo-200 bg-indigo-50 text-indigo-900',
  processing: 'border-indigo-200 bg-indigo-50 text-indigo-900',
  published: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  failed_retryable: 'border-rose-200 bg-rose-50 text-rose-900',
  failed_permanent: 'border-red-200 bg-red-50 text-red-900',
  needs_review: 'border-amber-300 bg-amber-50 text-amber-900',
  cancelled: 'border-slate-300 bg-slate-100 text-slate-600',
};

export function publicationStatusLabel(item: PublicationRow): string {
  if (item.provider_processing) return 'Meta đang xử lý';
  if (item.status === 'scheduled' && item.pausedAt) return 'Đã tạm dừng';
  return (
    (
      {
        scheduled: 'Đã lên lịch',
        queued: 'Đang chờ',
        processing: 'Đang đăng',
        published: 'Đã đăng',
        failed_retryable: 'Lỗi - thử lại',
        failed_permanent: 'Lỗi vĩnh viễn',
        needs_review: 'Cần kiểm tra',
        cancelled: 'Đã hủy',
        paused: 'Đã tạm dừng',
      } as Record<string, string>
    )[item.status] ?? item.status
  );
}

export function PublicationWeekView({
  rows,
  anchor,
  pageNames,
  campaignNames = {},
  onSelect,
}: {
  rows: PublicationRow[];
  anchor: Date;
  pageNames: Record<string, string>;
  campaignNames?: Record<string, string>;
  onSelect: (id: string) => void;
}) {
  const days = weekDays(anchor);
  const byDay = publicationsByWeek(rows, anchor);
  return (
    <section aria-label="Lịch đăng theo tuần" className="overflow-x-auto rounded-xl border bg-white">
      <div className="grid min-w-[980px] grid-cols-7 divide-x">
        {days.map((day) => {
          const items = byDay.get(publicationDayKey(day)) ?? [];
          return (
            <div key={publicationDayKey(day)} className="min-h-64 p-2">
              <h3 className="mb-3 border-b pb-2 text-center text-sm font-semibold">
                {new Intl.DateTimeFormat('vi-VN', {
                  weekday: 'short',
                  day: '2-digit',
                  month: '2-digit',
                }).format(day)}
              </h3>
              <div className="space-y-2">
                {items.map((item) => {
                  const pageName = pageNames[item.facebookPageId] ?? 'Page không xác định';
                  const campaignName = item.campaignId ? campaignNames[item.campaignId] : null;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelect(item.id)}
                      className={`w-full rounded-lg border p-2 text-left text-xs ${item.pausedAt ? 'border-slate-300 bg-slate-100 text-slate-600' : (COLOR[item.status] ?? 'border-slate-200 bg-slate-50')}`}
                    >
                      <time
                        dateTime={item.scheduledAt}
                        title={new Date(item.scheduledAt).toISOString()}
                        className="block font-bold"
                      >
                        {new Date(item.scheduledAt).toLocaleTimeString('vi-VN', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </time>
                      <span className="mt-1 block truncate">Page: {pageName}</span>
                      {campaignName ? (
                        <span className="mt-1 block truncate">Campaign: {campaignName}</span>
                      ) : null}
                      <span className="mt-1 block">{publicationStatusLabel(item)}</span>
                    </button>
                  );
                })}
                {!items.length && <p className="text-center text-xs text-slate-400">Trống</p>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
