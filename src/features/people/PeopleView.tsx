import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Eye,
  EyeOff,
  Merge,
  Pencil,
  ScanFace,
  Search,
  Settings,
  Star,
  Users,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { PersonNameCombobox } from '@/features/people/PersonNameCombobox'
import { useT } from '@/i18n'
import { localizePersonName } from '@/i18n/localizeBackend'
import { backend } from '@/lib/backend'
import { cn } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'

const PEOPLE_PAGE_SIZE = 120
const MERGE_CANDIDATE_LIMIT = 60

export function PeopleView() {
  const t = useT()
  const backendMode = useBicasaStore((s) => s.backendMode)
  const persons = useBicasaStore((s) => s.persons)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const showHiddenPersons = useBicasaStore((s) => s.showHiddenPersons)
  const setShowHiddenPersons = useBicasaStore((s) => s.setShowHiddenPersons)
  const aiModels = useBicasaStore((s) => s.aiModels)
  const faceScanCounts = useBicasaStore((s) => s.faceScanCounts)
  const faceScanProgress = useBicasaStore((s) => s.faceScanProgress)
  const selectedPersonIds = useBicasaStore((s) => s.selectedPersonIds)
  const personFilterMode = useBicasaStore((s) => s.personFilterMode)
  const pendingRenameMerge = useBicasaStore((s) => s.pendingRenameMerge)

  const startFaceScan = useBicasaStore((s) => s.startFaceScan)
  const openSettings = useBicasaStore((s) => s.openSettings)
  const ensurePersonsClustered = useBicasaStore((s) => s.ensurePersonsClustered)
  const savedPeopleScrollOffset = useBicasaStore((s) => s.savedPeopleScrollOffset)
  const setSavedPeopleScrollOffset = useBicasaStore((s) => s.setSavedPeopleScrollOffset)
  const navigateToPersonDetail = useBicasaStore((s) => s.navigateToPersonDetail)
  const navigateToPeopleFilter = useBicasaStore((s) => s.navigateToPeopleFilter)
  const toggleSelectPersonId = useBicasaStore((s) => s.toggleSelectPersonId)
  const clearSelectedPersonIds = useBicasaStore((s) => s.clearSelectedPersonIds)
  const setPersonFilterMode = useBicasaStore((s) => s.setPersonFilterMode)
  const renamePerson = useBicasaStore((s) => s.renamePerson)
  const mergePersons = useBicasaStore((s) => s.mergePersons)
  const toggleHidePerson = useBicasaStore((s) => s.toggleHidePerson)
  const togglePersonFavorite = useBicasaStore((s) => s.togglePersonFavorite)

  const scrollRef = useRef<HTMLDivElement>(null)
  const lastScrollTopRef = useRef(savedPeopleScrollOffset)
  const hasRestoredScrollRef = useRef(false)
  const pendingScrollLockRef = useRef<number | null>(null)
  const prevPendingRenameMergeRef = useRef(pendingRenameMerge)
  const prevMergeSourceIdRef = useRef<string | null>(null)
  const prevEditingIdRef = useRef<string | null>(null)
  const prevVisibleCountRef = useRef(0)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null)
  const [mergeTargetId, setMergeTargetId] = useState<string>('')
  const [mergeQuery, setMergeQuery] = useState('')
  const [peopleQuery, setPeopleQuery] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(PEOPLE_PAGE_SIZE)
  const [multiSelectMode, setMultiSelectMode] = useState(false)
  const [matchCount, setMatchCount] = useState<number>(0)
  const [isCounting, setIsCounting] = useState(false)
  const loadMoreRef = useRef<HTMLDivElement>(null)

  const lockScrollPosition = () => {
    const el = scrollRef.current
    const top = el ? el.scrollTop : lastScrollTopRef.current
    pendingScrollLockRef.current = top
    lastScrollTopRef.current = top
  }

  // Seamlessly cluster any Phase 3A unassigned faces upon entering People view (no rescan needed)
  useEffect(() => {
    if (backendMode === 'tauri') {
      void ensurePersonsClustered()
    }
  }, [backendMode, ensurePersonsClustered])

  const photoCountByPerson = useMemo(() => {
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
  }, [backendMode, persons, mediaItems])

  // Live count for multi-person AND/OR filter bar
  useEffect(() => {
    if (selectedPersonIds.length === 0) {
      setMatchCount(0)
      return
    }
    if (backendMode === 'tauri') {
      let active = true
      setIsCounting(true)
      const numericIds = selectedPersonIds.map(Number).filter((n) => !Number.isNaN(n))
      void backend
        .countMediaByPersons(numericIds, personFilterMode)
        .then((cnt) => {
          if (active) setMatchCount(cnt)
        })
        .catch(() => {
          if (active) setMatchCount(0)
        })
        .finally(() => {
          if (active) setIsCounting(false)
        })
      return () => {
        active = false
      }
    }
    const cnt = mediaItems.filter((m) => {
      const present = new Set(m.faces.map((f) => f.personId).filter(Boolean))
      return personFilterMode === 'and'
        ? selectedPersonIds.every((pid) => present.has(pid))
        : selectedPersonIds.some((pid) => present.has(pid))
    }).length
    setMatchCount(cnt)
  }, [backendMode, selectedPersonIds, personFilterMode, mediaItems])

  const hiddenCount = useMemo(
    () => persons.reduce((acc, p) => (p.isHidden ? acc + 1 : acc), 0),
    [persons],
  )
  const visiblePersons = useMemo(
    () => (showHiddenPersons ? persons : persons.filter((p) => !p.isHidden)),
    [persons, showHiddenPersons],
  )
  const filteredPersons = useMemo(() => {
    const q = peopleQuery.trim().toLowerCase()
    if (!q) return visiblePersons
    return visiblePersons.filter((p) => {
      const localized = localizePersonName(p.name, p.isUnnamed, t).toLowerCase()
      return localized.includes(q) || p.name.toLowerCase().includes(q)
    })
  }, [visiblePersons, peopleQuery, t])
  const pagedPersons = useMemo(
    () => filteredPersons.slice(0, visibleLimit),
    [filteredPersons, visibleLimit],
  )
  const hasMorePersons = filteredPersons.length > pagedPersons.length

  const mergeSource = useMemo(
    () => (mergeSourceId ? persons.find((p) => p.id === mergeSourceId) ?? null : null),
    [persons, mergeSourceId],
  )
  const mergeCandidates = useMemo(() => {
    if (!mergeSourceId) return []
    const q = mergeQuery.trim().toLowerCase()
    const base = persons.filter((p) => {
      if (p.id === mergeSourceId) return false
      if (!q) return true
      const localized = localizePersonName(p.name, p.isUnnamed, t).toLowerCase()
      return localized.includes(q) || p.name.toLowerCase().includes(q)
    })
    base.sort((a, b) => {
      if (a.isUnnamed !== b.isUnnamed) return a.isUnnamed ? 1 : -1
      const diff = (photoCountByPerson.get(b.id) ?? 0) - (photoCountByPerson.get(a.id) ?? 0)
      if (diff !== 0) return diff
      return Number(a.id) - Number(b.id)
    })
    return base
  }, [persons, mergeSourceId, mergeQuery, photoCountByPerson, t])
  const displayedMergeCandidates = useMemo(
    () => mergeCandidates.slice(0, MERGE_CANDIDATE_LIMIT),
    [mergeCandidates],
  )
  const selectedPersons = useMemo(
    () =>
      selectedPersonIds
        .map((id) => persons.find((p) => p.id === id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p)),
    [selectedPersonIds, persons],
  )

  // Auto-load next batch when scrolling near the bottom sentinel
  useEffect(() => {
    if (!hasMorePersons) return
    const sentinel = loadMoreRef.current
    const root = scrollRef.current
    if (!sentinel || !root || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleLimit((prev) => prev + PEOPLE_PAGE_SIZE)
        }
      },
      { root, rootMargin: '200px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMorePersons, pagedPersons.length])

  const activeModel = aiModels.find((m) => m.active) ?? null
  const scannedImages = faceScanCounts?.scannedImages ?? 0
  const pendingImages = faceScanCounts?.pendingImages ?? 0
  const totalFaces = faceScanCounts?.totalFaces ?? 0
  const isSelecting = multiSelectMode || selectedPersonIds.length > 0

  useEffect(() => {
    if (multiSelectMode) {
      setEditingId(null)
      return
    }
    if (editingId && !visiblePersons.some((p) => p.id === editingId)) {
      setEditingId(null)
    }
  }, [multiSelectMode, editingId, visiblePersons])

  // Restore scroll position once per mount when persons list is rendered
  useLayoutEffect(() => {
    if (hasRestoredScrollRef.current) return
    if (visiblePersons.length === 0) return
    const el = scrollRef.current
    if (!el) return
    hasRestoredScrollRef.current = true
    if (savedPeopleScrollOffset > 0) {
      el.scrollTop = savedPeopleScrollOffset
      lastScrollTopRef.current = savedPeopleScrollOffset
    }
  }, [visiblePersons.length, savedPeopleScrollOffset])

  // Preserve scrollTop across merge dialog open/close, rename edit close, and person removal
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return

    const renameMergeChanged = prevPendingRenameMergeRef.current !== pendingRenameMerge
    const mergeDialogChanged = prevMergeSourceIdRef.current !== mergeSourceId
    const editingChanged = prevEditingIdRef.current !== editingId
    const countChanged = prevVisibleCountRef.current !== visiblePersons.length

    prevPendingRenameMergeRef.current = pendingRenameMerge
    prevMergeSourceIdRef.current = mergeSourceId
    prevEditingIdRef.current = editingId
    prevVisibleCountRef.current = visiblePersons.length

    if (
      pendingScrollLockRef.current === null &&
      (renameMergeChanged || mergeDialogChanged || editingChanged || countChanged) &&
      lastScrollTopRef.current > 0
    ) {
      pendingScrollLockRef.current = lastScrollTopRef.current
    }

    if (pendingScrollLockRef.current === null) return

    const target = pendingScrollLockRef.current
    const applyClamped = () => {
      const container = scrollRef.current
      if (!container) return
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight)
      const clamped = Math.min(Math.max(0, target), maxScroll)
      container.scrollTop = clamped
      lastScrollTopRef.current = clamped
    }

    applyClamped()
    const rafId = window.requestAnimationFrame(() => {
      applyClamped()
      pendingScrollLockRef.current = null
    })
    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [visiblePersons.length, mergeSourceId, pendingRenameMerge, editingId])

  // Persist last scroll offset on unmount (when navigating to detail/filter)
  useEffect(() => {
    return () => {
      setSavedPeopleScrollOffset(lastScrollTopRef.current)
    }
  }, [setSavedPeopleScrollOffset])

  const openPersonDetail = (personId: string) => {
    if (scrollRef.current) {
      lastScrollTopRef.current = scrollRef.current.scrollTop
      setSavedPeopleScrollOffset(scrollRef.current.scrollTop)
    }
    navigateToPersonDetail(personId)
  }

  const openPeopleFilter = () => {
    if (scrollRef.current) {
      lastScrollTopRef.current = scrollRef.current.scrollTop
      setSavedPeopleScrollOffset(scrollRef.current.scrollTop)
    }
    navigateToPeopleFilter(selectedPersonIds, personFilterMode)
  }

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div
        ref={scrollRef}
        onScroll={(e) => {
          if (pendingScrollLockRef.current !== null) return
          lastScrollTopRef.current = e.currentTarget.scrollTop
        }}
        className="flex-1 overflow-y-auto px-6 py-5 pb-24 [overflow-anchor:none]"
      >
        {/* Header */}
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
              {t('people.title')}
            </h1>
            <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
              {backendMode === 'tauri'
                ? t('people.subtitleTauri')
                : t('people.subtitleMock')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {visiblePersons.length > 0 && (
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={peopleQuery}
                  onChange={(e) => setPeopleQuery(e.target.value)}
                  placeholder={t('people.searchPlaceholder')}
                  className="h-8 w-44 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                />
                {peopleQuery && (
                  <button
                    type="button"
                    onClick={() => setPeopleQuery('')}
                    className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    aria-label={t('people.clearSearch')}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}
            {visiblePersons.length >= 2 && (
              <Button
                variant={isSelecting ? 'primary' : 'default'}
                size="sm"
                onClick={() => {
                  if (isSelecting) {
                    setMultiSelectMode(false)
                    clearSelectedPersonIds()
                  } else {
                    setMultiSelectMode(true)
                  }
                }}
              >
                <Users className="h-3.5 w-3.5" />
                {isSelecting ? t('people.exitMultiSelect') : t('people.enterMultiSelect')}
              </Button>
            )}
            {hiddenCount > 0 && (
              <Button
                variant="default"
                size="sm"
                onClick={() => setShowHiddenPersons(!showHiddenPersons)}
              >
                {showHiddenPersons ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {showHiddenPersons
                  ? t('people.hideHidden')
                  : t('people.showHidden', { count: hiddenCount })}
              </Button>
            )}
          </div>
        </div>

        {/* Inline Multi-Select Filter Bar (appears whenever >= 1 person is selected) */}
        {selectedPersons.length > 0 && (
          <div className="mb-5 flex flex-wrap items-center gap-3 rounded-[12px] border border-[var(--accent)]/40 bg-[var(--bg-sidebar)]/95 px-4 py-2.5 shadow-lg backdrop-blur-md">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {selectedPersons.map((p) => {
                const label = localizePersonName(p.name, p.isUnnamed, t)
                return (
                <span
                  key={p.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] py-0.5 pl-1 pr-2 text-[12px] font-medium text-[var(--text-primary)]"
                >
                  {p.coverAvatarUrl ? (
                    <img
                      src={p.coverAvatarUrl}
                      alt={label}
                      loading="lazy"
                      decoding="async"
                      className="h-5 w-5 rounded-full object-cover"
                    />
                  ) : (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-canvas)] text-[10px] text-[var(--text-muted)]">
                      {t('grid.personShort')}
                    </span>
                  )}
                  <span className="max-w-[110px] truncate">{label}</span>
                  <button
                    type="button"
                    onClick={() => toggleSelectPersonId(p.id)}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    aria-label={t('people.removeFromSelection', { name: label })}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
                )
              })}
            </div>

            {selectedPersons.length >= 2 && (
              <div className="flex shrink-0 items-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                <button
                  type="button"
                  onClick={() => setPersonFilterMode('and')}
                  className={cn(
                    'whitespace-nowrap rounded-[5px] px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                    personFilterMode === 'and'
                      ? 'bg-[var(--accent)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {t('people.filterAnd')}
                </button>
                <button
                  type="button"
                  onClick={() => setPersonFilterMode('or')}
                  className={cn(
                    'whitespace-nowrap rounded-[5px] px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                    personFilterMode === 'or'
                      ? 'bg-[var(--accent)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {t('people.filterOr')}
                </button>
              </div>
            )}

            <div className="flex shrink-0 items-center gap-2">
              <span className="tabular-nums text-[12px] font-medium text-[var(--text-secondary)]">
                {isCounting
                  ? t('people.calculating')
                  : t('people.matchCount', { count: matchCount.toLocaleString() })}
              </span>
              <Button
                variant="primary"
                size="sm"
                onClick={openPeopleFilter}
              >
                {t('people.viewPhotos')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  clearSelectedPersonIds()
                  setMultiSelectMode(false)
                }}
              >
                {t('people.clearSelection')}
              </Button>
            </div>
          </div>
        )}

        {visiblePersons.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-sidebar)]/40 px-6 py-16 text-center">
            {!activeModel ? (
              <>
                <div className="text-[14px] font-medium text-[var(--text-primary)]">
                  {t('people.emptyNoModelTitle')}
                </div>
                <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
                  {t('people.emptyNoModelDesc')}
                </p>
                {backendMode === 'tauri' && (
                  <Button
                    variant="primary"
                    size="sm"
                    className="mt-4"
                    onClick={() => openSettings('ai')}
                  >
                    <Settings className="h-3.5 w-3.5" />
                    {t('people.goDownloadModel')}
                  </Button>
                )}
              </>
            ) : scannedImages === 0 ? (
              <>
                <div className="text-[14px] font-medium text-[var(--text-primary)]">
                  {t('people.emptyNotScannedTitle')}
                </div>
                <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
                  {t('people.emptyNotScannedDescBefore')}
                  <strong className="font-medium text-[var(--text-secondary)]">
                    {t('people.emptyNotScannedDescStrong')}
                  </strong>
                  {t('people.emptyNotScannedDescAfter')}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={Boolean(faceScanProgress)}
                    onClick={() => void startFaceScan('all')}
                  >
                    <ScanFace className="h-3.5 w-3.5" />
                    {faceScanProgress
                      ? t('people.scanningProgress', {
                          processed: faceScanProgress.processed,
                          total: faceScanProgress.total,
                        })
                      : t('people.scanAllIndexed')}
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => openSettings('ai')}
                  >
                    {t('people.goAiSettings')}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="tabular-nums text-[14px] font-medium text-[var(--text-primary)]">
                  {t('people.emptyScannedTitle', {
                    scanned: scannedImages.toLocaleString(),
                    faces: totalFaces.toLocaleString(),
                  })}
                </div>
                <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
                  {totalFaces > 0
                    ? t('people.emptyScannedDescReady')
                    : t('people.emptyScannedDescNone')}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {totalFaces > 0 && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void ensurePersonsClustered()}
                    >
                      <ScanFace className="h-3.5 w-3.5" />
                      {t('people.clusterNow')}
                    </Button>
                  )}
                  {pendingImages > 0 && !faceScanProgress && (
                    <Button
                      variant="default"
                      size="sm"
                      onClick={() => void startFaceScan('all')}
                    >
                      {t('people.continueScanRemaining', {
                        count: pendingImages.toLocaleString(),
                      })}
                    </Button>
                  )}
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => openSettings('ai')}
                  >
                    {t('people.manageAiSettings')}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : filteredPersons.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-sidebar)]/40 px-6 py-16 text-center">
            <p className="text-[13px] text-[var(--text-secondary)]">
              {t('people.noSearchMatches', { query: peopleQuery })}
            </p>
            <Button
              variant="default"
              size="sm"
              className="mt-3"
              onClick={() => setPeopleQuery('')}
            >
              {t('people.clearSearch')}
            </Button>
          </div>
        ) : (
          /* Circular Portrait Grid */
          <>
          <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {pagedPersons.map((person) => {
              const count = photoCountByPerson.get(person.id) ?? 0
              const isEditing = editingId === person.id
              const isChecked = selectedPersonIds.includes(person.id)
              const displayName = localizePersonName(person.name, person.isUnnamed, t)

              return (
                <div
                  key={person.id}
                  className={cn(
                    'group relative flex flex-col items-center rounded-[12px] border p-4 transition-colors',
                    isChecked
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/70 hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]/80',
                    person.isHidden && 'opacity-55',
                  )}
                >
                  {/* Multi-select checkbox (top-left) */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleSelectPersonId(person.id)
                    }}
                    className={cn(
                      'absolute left-2.5 top-2.5 z-10 flex h-5 w-5 items-center justify-center rounded-[5px] border transition-opacity cursor-pointer',
                      isChecked
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white opacity-100'
                        : isSelecting
                          ? 'border-[var(--border-strong)] bg-[var(--bg-canvas)]/80 text-transparent opacity-100 hover:border-[var(--accent)]'
                          : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]/80 text-transparent opacity-0 group-hover:opacity-100 hover:border-[var(--accent)]',
                    )}
                    title={isChecked ? t('people.deselectTitle') : t('people.toggleSelectTitle')}
                    aria-label={
                      isChecked
                        ? t('people.deselectAria', { name: displayName })
                        : t('people.selectAria', { name: displayName })
                    }
                  >
                    <Check className="h-3 w-3" />
                  </button>

                  {/* Quick hover actions (top-right) */}
                  <div
                    className={cn(
                      'absolute right-2 top-2 z-10 flex items-center gap-0.5 transition-opacity',
                      person.isFavorite
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100',
                    )}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        lockScrollPosition()
                        togglePersonFavorite(person.id)
                      }}
                      className={cn(
                        'flex h-6 w-6 items-center justify-center rounded-[5px] hover:bg-[var(--bg-chip)] cursor-pointer transition-colors',
                        person.isFavorite
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] opacity-0 group-hover:opacity-100',
                      )}
                      title={
                        person.isFavorite
                          ? t('people.unfavoriteTitle')
                          : t('people.favoriteTitle')
                      }
                      aria-label={
                        person.isFavorite
                          ? t('people.unfavoriteTitle')
                          : t('people.favoriteTitle')
                      }
                    >
                      <Star
                        className={cn('h-3 w-3', person.isFavorite && 'fill-current')}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        lockScrollPosition()
                        setEditingId(person.id)
                        setNameDraft(person.isUnnamed ? '' : person.name)
                      }}
                      className={cn(
                        'flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer transition-opacity',
                        person.isFavorite && 'opacity-0 group-hover:opacity-100',
                      )}
                      title={t('people.renameTitle')}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        lockScrollPosition()
                        setMergeQuery('')
                        setMergeSourceId(person.id)
                        setMergeTargetId(persons.find((p) => p.id !== person.id)?.id ?? '')
                      }}
                      className={cn(
                        'flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer transition-opacity',
                        person.isFavorite && 'opacity-0 group-hover:opacity-100',
                      )}
                      title={t('people.mergeTitle')}
                    >
                      <Merge className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        lockScrollPosition()
                        toggleHidePerson(person.id)
                      }}
                      className={cn(
                        'flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer transition-opacity',
                        person.isFavorite && 'opacity-0 group-hover:opacity-100',
                      )}
                      title={person.isHidden ? t('people.unhideTitle') : t('people.hideTitle')}
                    >
                      {person.isHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      if (isSelecting) {
                        toggleSelectPersonId(person.id)
                      } else {
                        openPersonDetail(person.id)
                      }
                    }}
                    className={cn(
                      'relative mb-3 h-24 w-24 overflow-hidden rounded-full bg-[var(--bg-canvas)] ring-2 transition-transform duration-150 group-hover:scale-[1.03] cursor-pointer',
                      isChecked
                        ? 'ring-[var(--accent)]'
                        : 'ring-[var(--border-subtle)] group-hover:ring-[var(--accent)]/60',
                    )}
                  >
                    {person.coverAvatarUrl ? (
                      <img
                        src={person.coverAvatarUrl}
                        alt={displayName}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                        <ScanFace className="h-8 w-8" />
                      </div>
                    )}
                  </button>

                  {isEditing ? (
                    <PersonNameCombobox
                      inputId={`person-rename-${person.id}`}
                      inputName="personName"
                      value={nameDraft}
                      onChange={setNameDraft}
                      excludePersonId={person.id}
                      photoCountMap={photoCountByPerson}
                      allowEmptySubmit={!person.isUnnamed}
                      createRowMode="name"
                      dropdownMode="portal"
                      autoCancelOnBlur
                      autoFocus
                      centeredInput
                      placeholder={t('people.nameInputPlaceholder')}
                      submitTitle={t('grid.saveNameTitle')}
                      className="w-full"
                      onSubmitText={(val) => {
                        lockScrollPosition()
                        const trimmed = val.trim()
                        if (trimmed || !person.isUnnamed) {
                          if (person.isUnnamed || trimmed !== person.name) {
                            renamePerson(person.id, trimmed)
                          }
                        }
                        setEditingId(null)
                      }}
                      onSelectPerson={(cand) => {
                        lockScrollPosition()
                        renamePerson(person.id, cand.name, { preferredTargetId: cand.id })
                        setEditingId(null)
                      }}
                      onCancel={() => {
                        lockScrollPosition()
                        setEditingId(null)
                      }}
                    />
                  ) : person.isUnnamed ? (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(person.id)
                        setNameDraft('')
                      }}
                      title={t('grid.clickToName')}
                      className="group/name inline-flex max-w-full items-center gap-1 rounded px-1 text-[13px] font-medium italic text-[var(--text-secondary)] decoration-[var(--border-strong)] decoration-dashed underline-offset-4 hover:text-[var(--text-primary)] hover:underline cursor-text"
                    >
                      <span className="truncate">{displayName}</span>
                      <Pencil className="h-2.5 w-2.5 shrink-0 opacity-0 transition-opacity group-hover/name:opacity-80" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openPersonDetail(person.id)}
                      className="max-w-full truncate text-[13px] font-medium text-[var(--text-primary)] cursor-pointer"
                    >
                      {displayName}
                    </button>
                  )}

                  <span className="mt-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">
                    {t(count === 1 ? 'people.photoCountOne' : 'people.photoCount', {
                      count: count.toLocaleString(),
                    })}
                  </span>
                </div>
              )
            })}
          </div>
          {hasMorePersons && (
            <div ref={loadMoreRef} className="mt-6 flex justify-center">
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  lockScrollPosition()
                  setVisibleLimit((prev) => prev + PEOPLE_PAGE_SIZE)
                }}
              >
                {t('people.loadMore', {
                  shown: pagedPersons.length.toLocaleString(),
                  total: filteredPersons.length.toLocaleString(),
                })}
              </Button>
            </div>
          )}
          </>
        )}
      </div>

      {/* Merge Person Dialog */}
      <Dialog
        open={Boolean(mergeSource)}
        onOpenChange={(o) => {
          if (!o) {
            lockScrollPosition()
            setMergeSourceId(null)
          }
        }}
      >
        <DialogContent
          className="max-w-md"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{t('people.mergeDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('people.mergeDialogDesc', {
                name: mergeSource
                  ? localizePersonName(mergeSource.name, mergeSource.isUnnamed, t)
                  : '',
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 px-5 pb-5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
              <input
                type="text"
                value={mergeQuery}
                onChange={(e) => setMergeQuery(e.target.value)}
                placeholder={t('people.mergeSearchPlaceholder')}
                className="h-8 w-full rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
              />
              {mergeQuery && (
                <button
                  type="button"
                  onClick={() => setMergeQuery('')}
                  className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  aria-label={t('people.clearSearch')}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="max-h-60 space-y-1.5 overflow-y-auto">
              {displayedMergeCandidates.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-[var(--text-muted)]">
                  {t('people.mergeSearchEmpty')}
                </div>
              ) : (
                displayedMergeCandidates.map((cand) => {
                  const candName = localizePersonName(cand.name, cand.isUnnamed, t)
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => setMergeTargetId(cand.id)}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-[8px] border p-2 text-left transition-colors cursor-pointer',
                        mergeTargetId === cand.id
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)]',
                      )}
                    >
                      {cand.coverAvatarUrl ? (
                        <img
                          src={cand.coverAvatarUrl}
                          alt={candName}
                          loading="lazy"
                          decoding="async"
                          className="h-9 w-9 rounded-full object-cover"
                        />
                      ) : (
                        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-canvas)] text-[10px] text-[var(--text-muted)]">
                          {t('grid.personShort')}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                          {candName}
                        </div>
                        <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                          {(() => {
                            const c = photoCountByPerson.get(cand.id) ?? 0
                            return t(c === 1 ? 'people.photoCountOne' : 'people.photoCount', {
                              count: c.toLocaleString(),
                            })
                          })()}
                        </div>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
            {mergeCandidates.length > MERGE_CANDIDATE_LIMIT && (
              <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                {t('people.mergeSearchTruncated', {
                  shown: MERGE_CANDIDATE_LIMIT,
                  total: mergeCandidates.length.toLocaleString(),
                })}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  lockScrollPosition()
                  setMergeSourceId(null)
                }}
              >
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={!mergeSourceId || !mergeTargetId}
                onClick={() => {
                  lockScrollPosition()
                  if (mergeSourceId && mergeTargetId) {
                    mergePersons(mergeSourceId, mergeTargetId)
                  }
                  setMergeSourceId(null)
                }}
              >
                {t('people.confirmMerge')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
