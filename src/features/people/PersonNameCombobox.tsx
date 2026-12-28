import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Plus, ScanFace } from 'lucide-react'
import { useT } from '@/i18n'
import { localizePersonName } from '@/i18n/localizeBackend'
import { cn } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { Person } from '@/types/bicasa'

export interface PersonNameComboboxProps {
  value: string
  onChange: (value: string) => void
  onSubmitText: (value: string) => void
  onSelectPerson: (person: Person) => void
  onCancel?: () => void
  excludePersonId?: string | null
  /** Optional photo count overrides (useful in mock mode where person.photoCount is undefined) */
  photoCountMap?: Map<string, number>
  /** Whether submitting an empty string is allowed (e.g. reverting a named person to unnamed). Default: false */
  allowEmptySubmit?: boolean
  placeholder?: string
  submitTitle?: string
  autoFocus?: boolean
  /** Gate for programmatic focus (e.g. wait until a portaled popover is positioned). Default: true */
  focusReady?: boolean
  /** 'portal' (default): createPortal to document.body with fixed positioning & flip up/down (z-40). 'inline': renders directly below input inside parent popover. */
  dropdownMode?: 'portal' | 'inline'
  /** Default true: blur / outside pointerdown cancels edit mode. Set false inside LightboxView popover which handles outer dismissal. */
  autoCancelOnBlur?: boolean
  /** Label style for the create/name shortcut row at bottom of list */
  createRowMode?: 'create' | 'name'
  inputId?: string
  inputName?: string
  compact?: boolean
  centeredInput?: boolean
  className?: string
}

interface PortalPosition {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

export function PersonNameCombobox({
  value,
  onChange,
  onSubmitText,
  onSelectPerson,
  onCancel,
  excludePersonId = null,
  photoCountMap,
  allowEmptySubmit = false,
  placeholder,
  submitTitle,
  autoFocus = true,
  focusReady = true,
  dropdownMode = 'portal',
  autoCancelOnBlur = true,
  createRowMode = 'create',
  inputId,
  inputName = 'personName',
  compact = false,
  centeredInput = false,
  className,
}: PersonNameComboboxProps) {
  const t = useT()
  const persons = useBicasaStore((s) => s.persons)
  const backendMode = useBicasaStore((s) => s.backendMode)
  const mediaItems = useBicasaStore((s) => s.mediaItems)

  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const optionRefs = useRef<Map<number, HTMLButtonElement>>(new Map())
  const committedRef = useRef(false)

  const [activeIndex, setActiveIndex] = useState(-1)
  const [portalPos, setPortalPos] = useState<PortalPosition | null>(null)

  const effectiveCounts = useMemo(() => {
    if (photoCountMap) return photoCountMap
    const map = new Map<string, number>()
    if (backendMode === 'tauri') {
      for (const p of persons) {
        map.set(p.id, p.photoCount ?? 0)
      }
      return map
    }
    for (const item of mediaItems) {
      const uniqueIds = new Set(
        item.faces
          .map((f) => f.personId)
          .filter((pid): pid is string => pid !== null),
      )
      for (const pid of uniqueIds) {
        map.set(pid, (map.get(pid) ?? 0) + 1)
      }
    }
    return map
  }, [photoCountMap, backendMode, persons, mediaItems])

  const trimmedQuery = value.trim()
  const q = trimmedQuery.toLowerCase()

  const { candidates, showCreateRow } = useMemo(() => {
    const hasExactMatch =
      q.length > 0 &&
      persons.some((p) => {
        if (p.isUnnamed) return false
        const rawLower = p.name.trim().toLowerCase()
        const locLower = localizePersonName(p.name, p.isUnnamed, t).trim().toLowerCase()
        return rawLower === q || locLower === q
      })

    const matched: Array<{ person: Person; rank: number; count: number; label: string }> = []
    for (const p of persons) {
      if (p.id === excludePersonId) continue
      if (p.isUnnamed) continue
      const label = localizePersonName(p.name, p.isUnnamed, t)
      const rawLower = p.name.trim().toLowerCase()
      const locLower = label.trim().toLowerCase()
      let rank = 0
      if (q.length > 0) {
        const prefix = rawLower.startsWith(q) || locLower.startsWith(q)
        const sub = prefix || rawLower.includes(q) || locLower.includes(q)
        if (!sub) continue
        rank = prefix ? 0 : 1
      }
      matched.push({
        person: p,
        rank,
        count: effectiveCounts.get(p.id) ?? 0,
        label,
      })
    }

    matched.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank
      if (b.count !== a.count) return b.count - a.count
      return a.person.name.localeCompare(b.person.name)
    })

    return {
      candidates: matched,
      showCreateRow: q.length > 0 && !hasExactMatch,
    }
  }, [persons, excludePersonId, q, effectiveCounts, t])

  const hasDropdown = candidates.length > 0 || showCreateRow
  const totalOptions = candidates.length + (showCreateRow ? 1 : 0)

  // Reset keyboard highlight whenever query changes
  useEffect(() => {
    setActiveIndex(-1)
  }, [value])

  // Ensure keyboard-highlighted option stays visible inside scrollable list
  useEffect(() => {
    if (activeIndex < 0) return
    optionRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  // Focus input when mounted & positioned (avoid silent focus ignore on hidden elements)
  useEffect(() => {
    if (!autoFocus || !focusReady) return
    const el = inputRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    const len = el.value.length
    try {
      el.setSelectionRange(len, len)
    } catch {
      // ignore selection error on unsupported input states
    }
  }, [autoFocus, focusReady])

  // Outside pointerdown cancellation (fallback for non-focusable outside clicks)
  useEffect(() => {
    if (!autoCancelOnBlur || !onCancel) return
    const onPointerDown = (e: PointerEvent) => {
      if (committedRef.current) return
      const s = useBicasaStore.getState()
      if (s.pendingRenameMerge) return
      const target = e.target as Node | null
      if (!target) return
      if (containerRef.current?.contains(target)) return
      if (dropdownRef.current?.contains(target)) return
      onCancel()
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [autoCancelOnBlur, onCancel])

  // Portal dropdown fixed positioning with automatic up/down flip
  useLayoutEffect(() => {
    if (dropdownMode !== 'portal' || !hasDropdown) {
      setPortalPos(null)
      return
    }
    const updatePosition = () => {
      const anchor = containerRef.current
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      const margin = 8
      const gap = 4
      const desiredWidth = Math.max(Math.round(rect.width), 210)
      const width = Math.min(desiredWidth, window.innerWidth - margin * 2)
      const left = Math.round(
        Math.min(Math.max(margin, rect.left), Math.max(margin, window.innerWidth - width - margin)),
      )
      const spaceBelow = window.innerHeight - rect.bottom - gap - margin
      const spaceAbove = rect.top - gap - margin
      const flipUp = spaceBelow < 160 && spaceAbove > spaceBelow

      if (flipUp) {
        setPortalPos({
          left,
          width,
          bottom: Math.round(window.innerHeight - rect.top + gap),
          maxHeight: Math.max(110, Math.min(240, Math.floor(spaceAbove))),
        })
      } else {
        setPortalPos({
          left,
          width,
          top: Math.round(rect.bottom + gap),
          maxHeight: Math.max(110, Math.min(240, Math.floor(spaceBelow))),
        })
      }
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [dropdownMode, hasDropdown, candidates.length, showCreateRow, value])

  const commitSelect = (person: Person) => {
    if (committedRef.current) return
    committedRef.current = true
    onSelectPerson(person)
  }

  const commitSubmit = (rawValue: string) => {
    if (committedRef.current) return
    const cleaned = rawValue.trim()
    if (!cleaned && !allowEmptySubmit) return
    committedRef.current = true
    onSubmitText(rawValue)
  }

  const listItems = (
    <>
      {candidates.map(({ person, count, label }, idx) => {
        const isActive = idx === activeIndex
        return (
          <button
            key={person.id}
            ref={(el) => {
              if (el) optionRefs.current.set(idx, el)
              else optionRefs.current.delete(idx)
            }}
            type="button"
            role="option"
            aria-selected={isActive}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setActiveIndex(idx)}
            onClick={() => commitSelect(person)}
            className={cn(
              'flex w-full items-center gap-2 rounded-[5px] px-1.5 py-1 text-left text-[11px] transition-colors cursor-pointer',
              isActive
                ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
            )}
          >
            {person.coverAvatarUrl ? (
              <img
                src={person.coverAvatarUrl}
                alt={label}
                className="h-5 w-5 shrink-0 rounded-full object-cover ring-1 ring-[var(--border-subtle)]"
              />
            ) : (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-muted)] ring-1 ring-[var(--border-subtle)]">
                <ScanFace className="h-3 w-3" />
              </span>
            )}
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {person.isHidden && (
              <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1 py-0.5 text-[9px] text-[var(--text-muted)]">
                {t('renameMerge.hiddenBadge')}
              </span>
            )}
            <span className="shrink-0 tabular-nums text-[10px] text-[var(--text-muted)]">
              {count.toLocaleString()}
            </span>
          </button>
        )
      })}
      {showCreateRow && (
        <button
          ref={(el) => {
            if (el) optionRefs.current.set(candidates.length, el)
            else optionRefs.current.delete(candidates.length)
          }}
          type="button"
          role="option"
          aria-selected={activeIndex === candidates.length}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => setActiveIndex(candidates.length)}
          onClick={() => commitSubmit(trimmedQuery)}
          className={cn(
            'flex w-full items-center gap-1.5 rounded-[5px] px-1.5 py-1.5 text-left text-[11px] font-medium transition-colors cursor-pointer',
            candidates.length > 0 && 'mt-0.5 border-t border-[var(--border-subtle)] pt-1.5',
            activeIndex === candidates.length
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'text-[var(--accent-text)] hover:bg-[var(--accent-soft)]/70',
          )}
        >
          <Plus className="h-3 w-3 shrink-0" />
          <span className="truncate">
            {t(
              createRowMode === 'create'
                ? 'people.comboboxCreateNew'
                : 'people.comboboxNameAs',
              { name: trimmedQuery },
            )}
          </span>
        </button>
      )}
    </>
  )

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          commitSubmit(value)
        }}
        className="flex w-full items-center gap-1"
      >
        <input
          ref={inputRef}
          id={inputId}
          name={inputName}
          type="text"
          role="combobox"
          aria-expanded={hasDropdown}
          aria-autocomplete="list"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // Protect Chinese/Japanese/Korean IME composition
            if (e.nativeEvent.isComposing || e.keyCode === 229) return

            if (e.key === 'ArrowDown') {
              if (totalOptions === 0) return
              e.preventDefault()
              e.stopPropagation()
              setActiveIndex((prev) => (prev + 1) % totalOptions)
              return
            }
            if (e.key === 'ArrowUp') {
              if (totalOptions === 0) return
              e.preventDefault()
              e.stopPropagation()
              setActiveIndex((prev) => (prev <= 0 ? totalOptions - 1 : prev - 1))
              return
            }
            if (e.key === 'Enter') {
              if (activeIndex >= 0 && activeIndex < candidates.length) {
                e.preventDefault()
                e.stopPropagation()
                commitSelect(candidates[activeIndex].person)
                return
              }
              if (showCreateRow && activeIndex === candidates.length) {
                e.preventDefault()
                e.stopPropagation()
                commitSubmit(trimmedQuery)
                return
              }
              e.preventDefault()
              e.stopPropagation()
              if (trimmedQuery.length > 0 || allowEmptySubmit) {
                commitSubmit(value)
              }
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              onCancel?.()
            }
          }}
          onBlur={(e) => {
            if (!autoCancelOnBlur || committedRef.current || !onCancel) return
            const next = e.relatedTarget as Node | null
            if (next && (containerRef.current?.contains(next) || dropdownRef.current?.contains(next))) {
              return
            }
            onCancel()
          }}
          placeholder={placeholder}
          className={cn(
            'min-w-0 flex-1 rounded-[5px] bg-[var(--bg-canvas)] text-[var(--text-primary)] ring-1 ring-[var(--accent)] outline-none placeholder:text-[var(--text-muted)]',
            compact ? 'h-6 px-1.5 text-[12px]' : 'h-7 px-2 text-[12px]',
            centeredInput && 'text-center',
          )}
        />
        <button
          type="submit"
          onMouseDown={(e) => e.preventDefault()}
          title={submitTitle}
          className={cn(
            'flex shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent)] text-white hover:opacity-90 transition-opacity cursor-pointer',
            compact ? 'h-6 w-6' : 'h-7 w-7',
          )}
        >
          <Check className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
        </button>
      </form>

      {dropdownMode === 'inline' && hasDropdown && (
        <div
          ref={dropdownRef}
          role="listbox"
          data-face-popover="true"
          onMouseDown={(e) => e.preventDefault()}
          className="mt-1.5 max-h-36 overflow-y-auto overscroll-contain rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 space-y-0.5"
        >
          {listItems}
        </div>
      )}

      {dropdownMode === 'portal' &&
        hasDropdown &&
        portalPos &&
        createPortal(
          <div
            ref={dropdownRef}
            role="listbox"
            data-face-popover="true"
            onMouseDown={(e) => e.preventDefault()}
            className="fixed z-40 overflow-y-auto overscroll-contain rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-2xl backdrop-blur-md space-y-0.5"
            style={{
              left: portalPos.left,
              width: portalPos.width,
              top: portalPos.top,
              bottom: portalPos.bottom,
              maxHeight: portalPos.maxHeight,
            }}
          >
            {listItems}
          </div>,
          document.body,
        )}
    </div>
  )
}
