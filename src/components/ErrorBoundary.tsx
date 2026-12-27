import { Component, type ErrorInfo, type ReactNode } from 'react'
import { tSafe } from '@/i18n'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  message: string
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || String(error),
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Bicasa UI error:', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-[#111113] px-6 text-center text-[#f4f4f5]">
          <div className="text-[16px] font-semibold">
            {tSafe('errorBoundary.title', 'Something went wrong')}
          </div>
          <p className="max-w-md break-words rounded-[8px] border border-white/10 bg-[#18181b] px-4 py-2.5 text-[12px] text-[#a1a1aa]">
            {this.state.message}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-[6px] bg-[#3b82f6] px-4 py-2 text-[13px] font-medium text-white hover:brightness-110 cursor-pointer"
          >
            {tSafe('errorBoundary.reload', 'Reload Bicasa')}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
