import { AlertCircle, CheckCircle2, Info, Loader2, X } from 'lucide-react';

export type ToastKind = 'info' | 'loading' | 'success' | 'error';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}

const KIND_STYLES: Record<
  ToastKind,
  { border: string; iconColor: string; label: string }
> = {
  info: {
    border: 'border-slate-200',
    iconColor: 'text-blue-600',
    label: 'Status',
  },
  loading: {
    border: 'border-amber-200',
    iconColor: 'text-amber-600',
    label: 'Working',
  },
  success: {
    border: 'border-emerald-200',
    iconColor: 'text-emerald-600',
    label: 'Success',
  },
  error: {
    border: 'border-rose-200',
    iconColor: 'text-rose-600',
    label: 'Error',
  },
};

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="fixed bottom-5 right-5 z-50 flex w-[calc(100vw-2.5rem)] max-w-sm flex-col gap-2.5 pointer-events-none"
    >
      {toasts.map((toast) => {
        const style = KIND_STYLES[toast.kind];
        return (
          <div
            key={toast.id}
            role={toast.kind === 'error' ? 'alert' : 'status'}
            className={`animate-toast-enter pointer-events-auto flex items-start gap-3 rounded-xl border ${style.border} bg-white/95 px-4 py-3 backdrop-blur-md shadow-[0_8px_24px_-8px_rgba(15,23,42,0.16)]`}
          >
            <div className={`mt-0.5 shrink-0 ${style.iconColor}`} aria-hidden="true">
              {toast.kind === 'loading' && <Loader2 className="h-4 w-4 animate-spin" />}
              {toast.kind === 'success' && <CheckCircle2 className="h-4 w-4" />}
              {toast.kind === 'error' && <AlertCircle className="h-4 w-4" />}
              {toast.kind === 'info' && <Info className="h-4 w-4" />}
            </div>
            <div className="min-w-0 flex-1 text-sm font-medium leading-snug text-slate-900">
              {toast.message}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label={`Dismiss ${style.label} notification`}
              className="shrink-0 rounded-md p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
