import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { SwipeToast, type ToastTone } from './SwipeToast';

interface ToastItem {
  id: number;
  title: string;
  message?: string;
  tone: ToastTone;
}

interface ToastContextValue {
  notify: (title: string, tone?: ToastTone, message?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const notify = useCallback((title: string, tone: ToastTone = 'info', message?: string) => {
    const id = Date.now() + Math.random();
    setItems((current) => [...current.slice(-3), { id, title, tone, message }]);
  }, []);
  const value = useMemo(() => ({ notify }), [notify]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-viewport" aria-label="Notifikasi" aria-live="off">
        {items.map((item) => (
          <SwipeToast
            key={item.id}
            title={item.title}
            message={item.message}
            tone={item.tone}
            width={340}
            radius={10}
            duration={3500}
            pauseOnHover
            dismissible
            onClose={() => setItems((current) => current.filter((entry) => entry.id !== item.id))}
          />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast harus digunakan di dalam ToastProvider.');
  return context;
}
