type DateInput = string | Date | null | undefined;

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function validDate(value: DateInput): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** Consistent Vietnam-local timestamps; preserve UTC source in the title attribute. */
export function formatDateTime(value: DateInput): string {
  if (!value) return '—';
  const date = validDate(value);
  if (!date) return typeof value === 'string' ? value : '—';
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(date);
}

export function formatDate(value: DateInput): string {
  if (!value) return '—';
  const date = validDate(value);
  if (!date) return typeof value === 'string' ? value : '—';
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(date);
}
