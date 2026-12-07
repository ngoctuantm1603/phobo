import { useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';

type Status = { enabled: boolean; examplesAllowed?: boolean };
type Brand = { id: string; name: string };
type Result = { drafts: string[]; model: string; examplesUsed: number };

export function GrokCaption({
  brandId,
  body,
  onChange,
}: {
  brandId: string;
  body: string;
  onChange: (value: string) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState('');
  const [tone, setTone] = useState('than_thien');
  const [length, setLength] = useState('vua');
  const [useExamples, setUseExamples] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    let active = true;
    void api<Status>('/content/ai/status' + (brandId ? '?brandId=' + encodeURIComponent(brandId) : ''))
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch(() => {
        if (active) setStatus(null);
      });
    return () => {
      active = false;
    };
  }, [brandId]);

  async function generate() {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setResult(
        await api<Result>('/content/ai/caption-drafts', {
          method: 'POST',
          body: JSON.stringify({
            brandId,
            brief: brief.trim(),
            tone,
            length,
            count: 3,
            useExamples: status?.examplesAllowed !== false && useExamples,
          }),
        }),
      );
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? 'Đã đạt giới hạn 20 lần tạo nháp mỗi giờ.'
          : err instanceof ApiError && err.status === 503
            ? 'Tính năng AI chưa được bật.'
            : 'Không tạo được bản nháp. Vui lòng thử lại.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (!status?.enabled) return null;
  return (
    <>
      <button
        type="button"
        className="rounded-lg border border-indigo-300 px-3 py-2 text-sm font-medium text-indigo-700 disabled:opacity-50"
        disabled={!brandId}
        onClick={() => {
          setOpen(true);
          setResult(null);
          setError('');
        }}
      >
        ✨ Gợi ý bằng Grok
      </button>
      {!brandId && <p className="text-xs text-slate-500">Chọn thương hiệu để tạo caption.</p>}
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Gợi ý bằng Grok"
            className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-xl bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Gợi ý caption bằng Grok</h2>
              <button
                type="button"
                className="rounded border px-3 py-1"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Đóng
              </button>
            </div>
            <label className="mt-4 block text-sm font-medium">
              Ý chính (brief)
              <textarea
                className="mt-1 min-h-24 w-full rounded border p-2"
                value={brief}
                maxLength={1000}
                onChange={(e) => setBrief(e.target.value)}
              />
            </label>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                Giọng văn
                <select
                  className="mt-1 w-full rounded border p-2"
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                >
                  <option value="than_thien">Thân thiện</option>
                  <option value="chuyen_nghiep">Chuyên nghiệp</option>
                  <option value="hai_huoc">Hài hước</option>
                  <option value="ban_hang">Bán hàng</option>
                </select>
              </label>
              <label className="text-sm">
                Độ dài
                <select
                  className="mt-1 w-full rounded border p-2"
                  value={length}
                  onChange={(e) => setLength(e.target.value)}
                >
                  <option value="ngan">Ngắn</option>
                  <option value="vua">Vừa</option>
                  <option value="dai">Dài</option>
                </select>
              </label>
            </div>
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={status.examplesAllowed !== false && useExamples}
                disabled={status.examplesAllowed === false || busy}
                onChange={(e) => setUseExamples(e.target.checked)}
              />
              Dùng bài đã duyệt của brand làm mẫu (gửi nội dung sang xAI)
            </label>
            {status.examplesAllowed === false && (
              <p className="mt-1 text-xs text-slate-500">
                Thương hiệu này đã tắt gửi bài mẫu trong cấu hình.
              </p>
            )}
            <button
              type="button"
              className="mt-4 rounded-lg bg-indigo-700 px-4 py-2 text-white disabled:opacity-50"
              disabled={busy || brief.trim().length < 10}
              onClick={() => void generate()}
            >
              {busy ? 'Đang tạo...' : 'Tạo'}
            </button>
            {error && (
              <p role="alert" className="mt-3 text-sm text-red-700">
                {error}
              </p>
            )}
            {result && (
              <div className="mt-4 space-y-3">
                <p className="text-xs text-slate-500">Đã dùng {result.examplesUsed} bài mẫu</p>
                {result.drafts.map((draft, index) => (
                  <article key={index} className="rounded-lg border p-3">
                    <h3 className="text-sm font-semibold">Bản nháp {index + 1}</h3>
                    <p className="my-2 whitespace-pre-wrap text-sm">{draft}</p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="rounded border px-3 py-1"
                        onClick={() => {
                          if (!body.trim() || window.confirm('Thay nội dung đang soạn bằng bản nháp này?')) {
                            onChange(draft);
                            setOpen(false);
                          }
                        }}
                      >
                        Dùng bản này
                      </button>
                      <button
                        type="button"
                        className="rounded border px-3 py-1"
                        onClick={() => {
                          onChange(body.trim() ? body + '\n\n' + draft : draft);
                          setOpen(false);
                        }}
                      >
                        Chèn thêm
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
            <p className="mt-4 text-xs text-slate-500">Bản nháp do Grok tạo, kiểm tra trước khi đăng.</p>
          </section>
        </div>
      )}
    </>
  );
}

export function useCaptionBrands(enabled: boolean) {
  const [brands, setBrands] = useState<Brand[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void api<Brand[] | { data: Brand[] }>('/org/brands')
      .then((value) => {
        if (active) setBrands(Array.isArray(value) ? value : (value.data ?? []));
      })
      .catch(() => {
        if (active) setBrands([]);
      });
    return () => {
      active = false;
    };
  }, [enabled]);
  return brands;
}
