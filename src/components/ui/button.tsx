import * as React from 'react'
import { cn } from '@/lib/utils'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'outline'
  size?: 'sm' | 'md' | 'icon' | 'icon-sm'
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'md', type = 'button', ...props }, ref) => {
    const variantStyles: Record<NonNullable<ButtonProps['variant']>, string> = {
      default:
        'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-strong)]',
      primary:
        'bg-[var(--accent)] text-white border border-transparent hover:brightness-110 active:brightness-95',
      ghost:
        'bg-transparent text-[var(--text-secondary)] border border-transparent hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
      danger:
        'bg-[var(--danger-soft)] text-[var(--danger-text)] border border-[var(--danger)]/35 hover:bg-[var(--danger)]/20 hover:border-[var(--danger)]/55',
      outline:
        'bg-transparent text-[var(--text-primary)] border border-[var(--border-strong)] hover:bg-[var(--bg-surface)]',
    }

    const sizeStyles: Record<NonNullable<ButtonProps['size']>, string> = {
      sm: 'h-7 px-2.5 text-[12px] gap-1.5 rounded-[6px]',
      md: 'h-8 px-3 text-[13px] gap-1.5 rounded-[6px]',
      icon: 'h-8 w-8 rounded-[6px]',
      'icon-sm': 'h-7 w-7 rounded-[6px]',
    }

    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'inline-flex shrink-0 items-center justify-center font-medium transition-[background-color,color,border-color,filter] duration-120 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg-canvas)] disabled:pointer-events-none disabled:opacity-40 cursor-pointer',
          variantStyles[variant],
          sizeStyles[size],
          className,
        )}
        {...props}
      />
    )
  },
)
Button.displayName = 'Button'
