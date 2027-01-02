import { cn } from '@/lib/utils'

interface BicasaLoaderProps {
  size?: 'sm' | 'md'
  className?: string
}

/**
 * Scheme D "Twin Orbit" loader — minimal 1px circular track with two opposing accent dots.
 * Respects `prefers-reduced-motion: reduce` via `.bicasa-twin-orbit` in `index.css`.
 */
export function BicasaLoader({ size = 'md', className }: BicasaLoaderProps) {
  const isSm = size === 'sm'
  const dim = isSm ? 18 : 38
  const dot = isSm ? 4 : 6
  const dotOffset = -dot / 2

  return (
    <div
      role="status"
      aria-label="Loading"
      className={cn(
        'relative shrink-0 rounded-full border border-[var(--border-subtle)]',
        className,
      )}
      style={{ width: dim, height: dim }}
    >
      <div className="bicasa-twin-orbit absolute inset-0">
        <span
          className="absolute left-1/2 rounded-full bg-[var(--accent)]"
          style={{
            width: dot,
            height: dot,
            top: dotOffset,
            transform: 'translateX(-50%)',
          }}
        />
        <span
          className="absolute left-1/2 rounded-full bg-[var(--accent)] opacity-45"
          style={{
            width: dot,
            height: dot,
            bottom: dotOffset,
            transform: 'translateX(-50%)',
          }}
        />
      </div>
    </div>
  )
}
