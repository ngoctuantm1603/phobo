import { useEffect, useState } from 'react';

export function ToastHost() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    const receive = (event: Event) => {
      setMessage((event as CustomEvent<string>).detail);
    };
    window.addEventListener('phobo:toast', receive);
    return () => window.removeEventListener('phobo:toast', receive);
  }, []);
  if (!message) return null;
  return (
    <div
      role="status"
      className="fixed bottom-5 right-5 z-50 max-w-sm rounded-xl bg-slate-900 p-4 text-sm text-white shadow-xl"
    >
      <div className="flex items-center gap-4">
        <span>{message}</span>
        <button aria-label="Đóng thông báo" onClick={() => setMessage('')} className="font-bold">
          ×
        </button>
      </div>
    </div>
  );
}
