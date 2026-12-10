import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';
import { cn } from '@/utils/cn';

export type ToastVariant = 'success' | 'error' | 'info';

export interface ToastData {
  id: string;
  title: string;
  description?: string;
  variant?: ToastVariant;
  actionLabel?: string;
  onAction?: () => void;
}

export function ToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastData;
  onDismiss: (id: string) => void;
}) {
  const variant = toast.variant ?? 'info';

  const icons = {
    success: <CheckCircle2 className="h-4 w-4 text-[#ff3b1d] shrink-0" />,
    error: <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />,
    info: <Info className="h-4 w-4 text-[#f3f1ea] shrink-0" />,
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-2xl border border-[rgba(243,241,234,0.14)] bg-[#111114] p-4 shadow-2xl animate-kova-in'
      )}
    >
      <div className="mt-0.5">{icons[variant]}</div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-[#f3f1ea]">{toast.title}</p>
        {toast.description && (
          <p className="mt-0.5 text-xs text-[#807f78]">{toast.description}</p>
        )}
        {toast.actionLabel && toast.onAction && (
          <button
            type="button"
            onClick={() => {
              toast.onAction?.();
              onDismiss(toast.id);
            }}
            className="mt-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#ff3b1d] hover:text-[#ff6a3d] cursor-pointer"
          >
            {toast.actionLabel}
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="flex h-7 w-7 items-center justify-center rounded-full text-[#807f78] hover:bg-[#17171b] hover:text-[#f3f1ea] transition-colors cursor-pointer"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
