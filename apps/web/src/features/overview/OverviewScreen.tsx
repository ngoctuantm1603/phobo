import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDate, formatDateTime } from '../../lib/format';

interface Page {
  id: string;
  status: string;
}
interface Publication {
  id: string;
  status: string;
}
interface Notification {
  id: string;
  eventType?: string;
  event_type?: string;
  createdAt: string;
}
interface MetaConnection {
  id: string;
  status: string;
}
interface InsightAttentionPage {
  pageId: string;
  name: string;
  needs_attention?: boolean;
  anomaly?: { drop?: boolean; followers_decrease?: boolean };
}
interface Paged<T> {
  data: T[];
}

export default function OverviewScreen() {
  const { me, can } = useAuth();
  const [pages, setPages] = useState<Page[]>([]);
  const [publications, setPublications] = useState<Publication[]>([]);
  const [alerts, setAlerts] = useState<Notification[]>([]);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [attentionPages, setAttentionPages] = useState<InsightAttentionPage[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let alive = true;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + 86400000);
    const requests = [
      api<Paged<Page>>('/pages?limit=100').then((response) => {
        if (alive) setPages(response.data ?? []);
      }),
      ...(can('insights.view')
        ? [
            api<{ pages?: InsightAttentionPage[]; data?: { pages?: InsightAttentionPage[] } }>(
              `/insights/pages?metric[]=post_engagements&from=${new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}&granularity=day`,
            ).then((response) => {
              if (alive)
                setAttentionPages(
                  (response.pages ?? response.data?.pages ?? []).filter(
                    (item) => item.needs_attention || item.anomaly?.drop || item.anomaly?.followers_decrease,
                  ),
                );
            }),
          ]
        : []),
      api<Paged<Publication>>(
        `/publications?from=${encodeURIComponent(start.toISOString())}&to=${encodeURIComponent(end.toISOString())}&limit=100`,
      ).then((response) => {
        if (alive) setPublications(response.data ?? []);
      }),
      ...(can('notification.manage')
        ? [
            api<Paged<Notification>>('/notifications/log?limit=5').then((response) => {
              if (alive) setAlerts(response.data ?? []);
            }),
          ]
        : []),
      ...(can('meta.connect')
        ? [
            api<Paged<MetaConnection>>('/meta/connections').then((response) => {
              if (alive)
                setNeedsReconnect((response.data ?? []).some((item) => item.status === 'needs_reconnect'));
            }),
          ]
        : []),
    ];
    void Promise.allSettled(requests).then((results) => {
      if (!alive) return;
      if (results.some((result) => result.status === 'rejected'))
        setError('Một số chỉ số chưa tải được. Bạn có thể thử lại.');
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [revision, can]);

  const metrics = [
    {
      label: 'Pages hoạt động',
      value: pages.filter((page) => page.status === 'active').length,
      to: '/pages',
    },
    { label: 'Bài đăng hôm nay', value: publications.length },
    { label: 'Đã đăng', value: publications.filter((item) => item.status === 'published').length },
    {
      label: 'Cần xử lý',
      value: publications.filter((item) => ['needs_review', 'failed_retryable'].includes(item.status)).length,
      to: '/publications?status=needs_review,failed_retryable',
    },
  ];
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-5 lg:p-8">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Tổng quan</h1>
          <p className="text-sm text-slate-600">
            {me?.organization.name} · {formatDate(new Date())}
          </p>
        </div>
        <button
          onClick={() => {
            setError('');
            setLoading(true);
            setRevision((current) => current + 1);
          }}
          className="rounded-lg border bg-white px-4 py-2 text-sm"
        >
          Làm mới
        </button>
      </div>
      {error && (
        <p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-900">
          {error}
        </p>
      )}
      {needsReconnect && (
        <Link
          to="/meta/connections"
          className="block rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 underline"
        >
          Có kết nối Meta cần xác thực lại. Mở kết nối Meta để xử lý.
        </Link>
      )}
      {attentionPages.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-5" aria-label="Cần chú ý">
          <h2 className="font-semibold text-amber-900">Cần chú ý · {attentionPages.length} Page giảm mạnh</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {attentionPages.slice(0, 5).map((item) => (
              <li key={item.pageId}>
                <Link className="underline" to="/insights">
                  {item.name} · Giảm mạnh
                </Link>
              </li>
            ))}
          </ul>
          <Link className="mt-3 inline-block text-sm underline" to="/insights">
            Xem báo cáo Insights
          </Link>
        </section>
      )}
      <section aria-label="Chỉ số hôm nay" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric) => {
          const body = (
            <>
              <p className="text-sm text-slate-600">{metric.label}</p>
              <p className="mt-2 text-3xl font-semibold">{loading ? '…' : metric.value}</p>
            </>
          );
          return metric.to ? (
            <Link
              key={metric.label}
              className="rounded-xl border bg-white p-5 hover:border-slate-400"
              to={metric.to}
            >
              {body}
            </Link>
          ) : (
            <div key={metric.label} className="rounded-xl border bg-white p-5">
              {body}
            </div>
          );
        })}
      </section>
      <section className="rounded-xl border bg-white p-5">
        <h2 className="font-semibold">Truy cập nhanh</h2>
        <div className="mt-3 flex flex-wrap gap-3 text-sm">
          <Link className="rounded-lg border px-4 py-2" to="/content">
            Nội dung
          </Link>
          <Link className="rounded-lg border px-4 py-2" to="/publications">
            Lịch đăng
          </Link>
          <Link className="rounded-lg border px-4 py-2" to="/pages">
            Pages
          </Link>
        </div>
      </section>
      {can('notification.manage') && (
        <section className="rounded-xl border bg-white p-5">
          <h2 className="font-semibold">Thông báo gần đây</h2>
          {alerts.length ? (
            <ul className="mt-3 space-y-2 text-sm">
              {alerts.map((item) => (
                <li key={item.id} className="border-b pb-2">
                  {item.eventType ?? item.event_type ?? 'Thông báo'} · {formatDateTime(item.createdAt)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-slate-500">Chưa có thông báo.</p>
          )}
        </section>
      )}
    </main>
  );
}
