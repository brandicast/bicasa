import { useEffect, useMemo, useState } from 'react'
import { Image as ImageIcon, Search, Sparkles, User, Video } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useT } from '@/i18n'
import { localizePersonName } from '@/i18n/localizeBackend'
import { backend, mapMediaToUi, mapPersonToUi } from '@/lib/backend'
import { cn, formatShortDate } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { CropRecipe, MediaItem } from '@/types/bicasa'

type SearchScope = 'all' | 'keyword' | 'people'

interface SearchHit {
  id: string
  kind: 'media' | 'person'
  title: string
  subtitle: string
  thumbUrl: string
  isVideo?: boolean
  mediaId?: string
  mediaItem?: MediaItem
  editRecipe?: CropRecipe | null
  personId?: string
}

export function SearchModal() {
  const t = useT()
  const backendMode = useBicasaStore((s) => s.backendMode)
  const open = useBicasaStore((s) => s.searchOpen)
  const setSearchOpen = useBicasaStore((s) => s.setSearchOpen)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const persons = useBicasaStore((s) => s.persons)
  const openLightbox = useBicasaStore((s) => s.openLightbox)
  const openMediaFromSearch = useBicasaStore((s) => s.openMediaFromSearch)
  const navigateToPersonDetail = useBicasaStore((s) => s.navigateToPersonDetail)

  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<SearchScope>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const [remoteMediaHits, setRemoteMediaHits] = useState<SearchHit[] | null>(null)
  const [remotePersonHits, setRemotePersonHits] = useState<SearchHit[] | null>(null)

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIndex(0)
      setRemoteMediaHits(null)
      setRemotePersonHits(null)
    }
  }, [open])

  // Real SQLite FTS5 & real person search in Tauri mode
  useEffect(() => {
    if (!open || backendMode !== 'tauri') {
      setRemoteMediaHits(null)
      setRemotePersonHits(null)
      return
    }
    let cancelled = false
    const q = query.trim()
    const timer = window.setTimeout(() => {
      if (scope === 'all' || scope === 'people') {
        void backend
          .searchPersons(q, q ? 12 : 6)
          .then((rows) => {
            if (cancelled) return
            const mapped = rows.map((r) => {
              const p = mapPersonToUi(r)
              return {
                id: `person-${p.id}`,
                kind: 'person' as const,
                title: localizePersonName(p.name, p.isUnnamed, t),
                subtitle: (() => {
                  const c = p.photoCount ?? 0
                  return t(
                    c === 1 ? 'search.personAlbumCountSubtitleOne' : 'search.personAlbumCountSubtitle',
                    { count: c },
                  )
                })(),
                thumbUrl: p.coverAvatarUrl,
                personId: p.id,
              }
            })
            setRemotePersonHits(mapped)
          })
          .catch(() => {
            if (!cancelled) setRemotePersonHits([])
          })
      } else {
        setRemotePersonHits([])
      }

      if (scope === 'all' || scope === 'keyword') {
        void backend
          .searchMedia(q, 40)
          .then((rows) => {
            if (cancelled) return
            const mapped = rows.map((r) => {
              const { item, recipe } = mapMediaToUi(r)
              return {
                id: `media-${item.id}`,
                kind: 'media' as const,
                title: item.filename,
                subtitle: `${item.exif?.camera ?? item.ext.toUpperCase()} · ${formatShortDate(item.takenAt)}`,
                thumbUrl: item.thumbUrl,
                isVideo: item.mediaType === 'video',
                mediaId: item.id,
                mediaItem: item,
                editRecipe: recipe,
              }
            })
            setRemoteMediaHits(mapped)
          })
          .catch(() => {
            if (!cancelled) setRemoteMediaHits([])
          })
      } else {
        setRemoteMediaHits([])
      }
    }, q ? 120 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, backendMode, query, scope, t])

  const hits = useMemo<SearchHit[]>(() => {
    const q = query.trim().toLowerCase()
    const results: SearchHit[] = []

    if (backendMode === 'tauri') {
      if ((scope === 'all' || scope === 'people') && remotePersonHits) {
        results.push(...remotePersonHits)
      }
      if ((scope === 'all' || scope === 'keyword') && remoteMediaHits) {
        results.push(...remoteMediaHits)
      }
      return results
    }

    if (scope === 'all' || scope === 'people') {
      const matchedPersons = persons.filter(
        (p) => !p.isHidden && (!q || p.name.toLowerCase().includes(q)),
      )
      for (const p of matchedPersons.slice(0, q ? 8 : 4)) {
        results.push({
          id: `person-${p.id}`,
          kind: 'person',
          title: localizePersonName(p.name, p.isUnnamed, t),
          subtitle: t('search.personAlbumSubtitle'),
          thumbUrl: p.coverAvatarUrl,
          personId: p.id,
        })
      }
    }

    if (scope === 'all' || scope === 'keyword') {
      const matchedMedia = mediaItems.filter((m) => {
        if (!q) return m.isFavorite
        const haystack = [
          m.filename,
          m.fullPath,
          m.ext,
          m.exif?.camera ?? '',
          m.exif?.lens ?? '',
          m.takenAt.slice(0, 10),
        ]
          .join(' ')
          .toLowerCase()
        return haystack.includes(q)
      })
      for (const m of matchedMedia.slice(0, 16)) {
        results.push({
          id: `media-${m.id}`,
          kind: 'media',
          title: m.filename,
          subtitle: `${m.exif?.camera ?? m.ext.toUpperCase()} · ${formatShortDate(m.takenAt)}`,
          thumbUrl: m.thumbUrl,
          isVideo: m.mediaType === 'video',
          mediaId: m.id,
          mediaItem: m,
        })
      }
    }

    return results
  }, [backendMode, remoteMediaHits, remotePersonHits, query, scope, mediaItems, persons, t])

  useEffect(() => {
    setActiveIndex(0)
  }, [query, scope])

  const selectHit = (hit: SearchHit | undefined) => {
    if (!hit) return
    setSearchOpen(false)
    if (hit.kind === 'person' && hit.personId) {
      navigateToPersonDetail(hit.personId)
    } else if (hit.kind === 'media') {
      if (hit.mediaItem) {
        openMediaFromSearch(hit.mediaItem, hit.editRecipe ?? undefined)
      } else if (hit.mediaId) {
        openLightbox(hit.mediaId)
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={setSearchOpen}>
      <DialogContent hideCloseButton className="top-[22%] max-w-xl translate-y-0 overflow-hidden p-0">
        <DialogTitle className="sr-only">{t('search.srTitle')}</DialogTitle>

        {/* Input Header */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <input
            id="bicasa-search-input"
            name="searchQuery"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIndex((i) => Math.min(hits.length - 1, i + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIndex((i) => Math.max(0, i - 1))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                selectHit(hits[activeIndex])
              }
            }}
            placeholder={t('search.placeholder')}
            className="flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-sans text-[10px] text-[var(--text-muted)]">
            Esc
          </kbd>
        </div>

        {/* SearchProvider filter chips */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-4 py-2">
          {(
            [
              { key: 'all', label: t('search.scopeAll') },
              { key: 'keyword', label: t('search.scopeKeyword') },
              { key: 'people', label: t('search.scopePeople') },
            ] as const
          ).map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => setScope(chip.key)}
              className={cn(
                'whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                scope === chip.key
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] ring-1 ring-[var(--accent)]/40'
                  : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              {chip.label}
            </button>
          ))}

          <span
            className="ml-auto inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-[var(--border-strong)] px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]"
            title={t('search.semanticPlannedTitle')}
          >
            <Sparkles className="h-3 w-3" />
            {t('search.semanticPlanned')}
          </span>
        </div>

        {/* Results */}
        <div className="max-h-[340px] overflow-y-auto p-2">
          {hits.length === 0 ? (
            <div className="py-10 text-center text-[12px] text-[var(--text-muted)]">
              {t('search.empty', { query })}
            </div>
          ) : (
            <div className="space-y-0.5">
              {!query.trim() && (
                <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  {t('search.recommendedHeader')}
                </div>
              )}
              {hits.map((hit, idx) => (
                <button
                  key={hit.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectHit(hit)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-[8px] px-2.5 py-2 text-left transition-colors cursor-pointer',
                    idx === activeIndex
                      ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      : 'hover:bg-[var(--bg-surface)]',
                  )}
                >
                  <img
                    src={hit.thumbUrl}
                    alt={hit.title}
                    className={cn(
                      'h-9 w-9 shrink-0 object-cover ring-1 ring-[var(--border-subtle)]',
                      hit.kind === 'person' ? 'rounded-full' : 'rounded-[5px]',
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {hit.title}
                    </div>
                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                      {hit.subtitle}
                    </div>
                  </div>
                  <span className="shrink-0 text-[var(--text-muted)]">
                    {hit.kind === 'person' ? (
                      <User className="h-3.5 w-3.5" />
                    ) : hit.isVideo ? (
                      <Video className="h-3.5 w-3.5" />
                    ) : (
                      <ImageIcon className="h-3.5 w-3.5" />
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
