import { useEffect, useState } from 'react';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastDetail {
  message: string;
  tone?: ToastTone;
}

export function showToast(message: string, tone: ToastTone = 'info') {
  window.dispatchEvent(new CustomEvent<ToastDetail>('phobo:toast', { detail: { message, tone } }));
}

export function ToastHost() {
  const [toast, setToast] = useState<ToastDetail | null>(null);
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<string | ToastDetail>).detail;
      setToast(typeof detail === 'string' ? { message: detail, tone: 'info' } : detail);
    };
    window.addEventListener('phobo:toast', receive);
    return () => window.removeEventListener('phobo:toast', receive);
  }, []);
  if (!toast?.message) return null;
  const toneClass =
    toast.tone === 'success' ? 'bg-emerald-700' : toast.tone === 'error' ? 'bg-red-700' : 'bg-slate-900';
  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      className={`fixed bottom-5 right-5 z-50 max-w-sm rounded-xl p-4 text-sm text-white shadow-xl ${toneClass}`}
    >
      <div className="flex items-center gap-4">
        <span>{toast.message}</span>
        <button aria-label="Đóng thông báo" onClick={() => setToast(null)} className="font-bold">
          ×
        </button>
      </div>
    </div>
  );
}
