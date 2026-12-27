import { CheckCircle2, Info, AlertCircle } from 'lucide-react'
import { useBicasaStore } from '@/stores/useBicasaStore'

export function ToastViewport() {
  const toasts = useBicasaStore((s) => s.toasts)
  const dismissToast = useBicasaStore((s) => s.dismissToast)

  if (toasts.length === 0) return null

  return (
    <div className="pointer-events-none fixed bottom-10 left-1/2 z-[80] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((toast) => (
        <button
          key={toast.id}
          type="button"
          onClick={() => dismissToast(toast.id)}
          className="pointer-events-auto flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 px-3.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] shadow-[0_10px_30px_rgba(0,0,0,0.26)] backdrop-blur-md animate-toast-in cursor-pointer"
        >
          {toast.tone === 'success' && <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success-text)]" />}
          {toast.tone === 'error' && <AlertCircle className="h-3.5 w-3.5 text-[var(--danger-text)]" />}
          {toast.tone === 'info' && <Info className="h-3.5 w-3.5 text-[var(--accent)]" />}
          <span>{toast.message}</span>
        </button>
      ))}
    </div>
  )
}
