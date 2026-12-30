import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Crop,
  Folder,
  FolderOpen,
  Heart,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Trash2,
  UserMinus,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { MediaContextMenu } from '@/components/MediaContextMenu'
import { PersonNameCombobox } from '@/features/people/PersonNameCombobox'
import { useT } from '@/i18n'
import { localizePersonName } from '@/i18n/localizeBackend'
import { backend, bicasaFaceUrl, pickDirectoryDialog } from '@/lib/backend'
import { cn, formatDuration, getExtensionLabel, hasCropChanges, isSpecialMediaExt } from '@/lib/utils'
import { MAX_MEDIA_LOAD_LIMIT, useBicasaStore } from '@/stores/useBicasaStore'
import type { MediaItem, PersonFaceThumb } from '@/types/bicasa'

const SUBFOLDER_COLLAPSE_THRESHOLD = 16

interface PhotoGridProps {
  items: MediaItem[]
}

function appendPriority(url: string, priority: number): string {
  if (url.startsWith('http://bicasa.localhost/') || url.startsWith('bicasa://')) {
    const sep = url.includes('?') ? '&' : '?'
    return `${url}${sep}p=${priority}`
  }
  return url
}

function ThumbnailImage({
  src,
  alt,
  editedStyle,
}: {
  src: string
  alt: string
  editedStyle?: React.CSSProperties
}) {
  const imgRef = useRef<HTMLImageElement>(null)
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const loaded = loadedSrc === src

  // Handle cached / data-URI images synchronously before paint so they never stay stuck at opacity: 0
  useLayoutEffect(() => {
    const el = imgRef.current
    if (el && el.complete && el.naturalWidth > 0) {
      setLoadedSrc(src)
    }
  }, [src])

  return (
    <>
      {!loaded && (
        <div
          className="pointer-events-none absolute inset-0 animate-pulse bg-[var(--bg-surface)]"
          aria-hidden="true"
        />
      )}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        loading="eager"
        decoding="async"
        draggable={false}
        onLoad={() => setLoadedSrc(src)}
        onError={() => setLoadedSrc(src)}
        className={cn(
          'h-full w-full object-cover object-center transition-[opacity,transform] duration-150 ease-out group-hover:scale-[1.015]',
          loaded ? 'opacity-100' : 'opacity-0',
        )}
        style={editedStyle}
      />
    </>
  )
}

export function PhotoGrid({ items }: PhotoGridProps) {
  const t = useT()
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerContainerRef = useRef<HTMLDivElement>(null)
  const dragPendingRef = useRef<{ id: string; startX: number; startY: number } | null>(null)
  const lastBrowseNotifyRef = useRef(0)
  const lastScrollSaveRef = useRef(0)
  const pendingScrollRestoreRef = useRef<number | null>(null)
  const [containerWidth, setContainerWidth] = useState(960)
  const [headerOffset, setHeaderOffset] = useState(0)
  const [subfoldersExpanded, setSubfoldersExpanded] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ item: MediaItem; x: number; y: number } | null>(null)
  const [coverPickerOpen, setCoverPickerOpen] = useState(false)
  const [coverCandidates, setCoverCandidates] = useState<PersonFaceThumb[]>([])
  const [coverLoading, setCoverLoading] = useState(false)
  const [isRenamingPerson, setIsRenamingPerson] = useState(false)
  const [personNameDraft, setPersonNameDraft] = useState('')
  const [selectedMediaIds, setSelectedMediaIds] = useState<string[]>([])
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null)
  const [pendingRemoveIds, setPendingRemoveIds] = useState<string[] | null>(null)
  const [isRemovingFromPerson, setIsRemovingFromPerson] = useState(false)
  const [confirmRemoveOfflineRoot, setConfirmRemoveOfflineRoot] = useState(false)

  const gridColumns = useBicasaStore((s) => s.gridColumns)
  const showFilenames = useBicasaStore((s) => s.showFilenames)
  const selectedMediaId = useBicasaStore((s) => s.selectedMediaId)
  const editRecipes = useBicasaStore((s) => s.editRecipes)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const activePersonId = useBicasaStore((s) => s.activePersonId)
  const personFilterIds = useBicasaStore((s) => s.personFilterIds)
  const personFilterMode = useBicasaStore((s) => s.personFilterMode)
  const setPersonFilterMode = useBicasaStore((s) => s.setPersonFilterMode)
  const setPersonCoverFace = useBicasaStore((s) => s.setPersonCoverFace)
  const renamePerson = useBicasaStore((s) => s.renamePerson)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const folders = useBicasaStore((s) => s.folders)
  const libraryRoots = useBicasaStore((s) => s.libraryRoots)
  const libraryRootStatuses = useBicasaStore((s) => s.libraryRootStatuses)
  const isCheckingRoots = useBicasaStore((s) => s.isCheckingRoots)
  const persons = useBicasaStore((s) => s.persons)
  const backendMode = useBicasaStore((s) => s.backendMode)
  const pauseAiOnBrowse = useBicasaStore((s) => s.pauseAiOnBrowse)
  const autoScanningFolderId = useBicasaStore((s) => s.autoScanningFolderId)
  const unscannedFolderCount = useBicasaStore((s) => s.unscannedFolderCount)
  const globalTotalMedia = useBicasaStore((s) => s.globalTotalMedia)
  const globalFavoriteCount = useBicasaStore((s) => s.globalFavoriteCount)
  const gentleBgIndex = useBicasaStore((s) => s.gentleBgIndex)
  const scanProgress = useBicasaStore((s) => s.scanProgress)
  const mediaLoadLimit = useBicasaStore((s) => s.mediaLoadLimit)
  const isLoadingMedia = useBicasaStore((s) => s.isLoadingMedia)

  const setSelectedMediaId = useBicasaStore((s) => s.setSelectedMediaId)
  const setGridColumns = useBicasaStore((s) => s.setGridColumns)
  const openLightbox = useBicasaStore((s) => s.openLightbox)
  const toggleFavorite = useBicasaStore((s) => s.toggleFavorite)
  const setSavedGridScrollOffset = useBicasaStore((s) => s.setSavedGridScrollOffset)
  const navigateToFolder = useBicasaStore((s) => s.navigateToFolder)
  const startIndexRoot = useBicasaStore((s) => s.startIndexRoot)
  const scanFolderSubtreeNow = useBicasaStore((s) => s.scanFolderSubtreeNow)
  const loadAllMediaInView = useBicasaStore((s) => s.loadAllMediaInView)
  const recheckLibraryRoots = useBicasaStore((s) => s.recheckLibraryRoots)
  const relocateLibraryRoot = useBicasaStore((s) => s.relocateLibraryRoot)
  const removeLibraryRoot = useBicasaStore((s) => s.removeLibraryRoot)
  const batchRemoveMediaFromPerson = useBicasaStore((s) => s.batchRemoveMediaFromPerson)

  // Track container width smoothly with ResizeObserver (floor avoids sub-pixel oscillation)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = Math.floor(entry.contentRect.width)
        if (next > 0) {
          setContainerWidth((prev) => (prev === next ? prev : next))
        }
      }
    })
    observer.observe(el)
    const initWidth = Math.floor(el.clientWidth || 960)
    setContainerWidth((prev) => (prev === initWidth ? prev : initWidth))
    return () => observer.disconnect()
  }, [])

  // Reset subfolder expansion & scroll to top whenever switching folders or library views
  // (Returning from Lightbox never unmounts PhotoGrid, so scrollTop stays exact to the pixel!)
  useEffect(() => {
    setSubfoldersExpanded(false)
  }, [activeFolderId])

  useEffect(() => {
    setIsRenamingPerson(false)
    setPersonNameDraft('')
  }, [activePersonId])

  // Clear single-person multi-select whenever navigating between views/persons/folders
  useEffect(() => {
    setSelectedMediaIds([])
    setSelectionAnchorId(null)
    setPendingRemoveIds(null)
    setConfirmRemoveOfflineRoot(false)
  }, [activeView, activePersonId, activeFolderId])

  // Prune stale IDs if current items list changes
  useEffect(() => {
    if (selectedMediaIds.length === 0 && selectionAnchorId === null) return
    const validIds = new Set(items.map((m) => m.id))
    setSelectedMediaIds((prev) => {
      const next = prev.filter((id) => validIds.has(id))
      return next.length === prev.length ? prev : next
    })
    setSelectionAnchorId((prev) => (prev && validIds.has(prev) ? prev : null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items])

  // Capture-phase Esc clears multi-select before useGlobalShortcuts navigates back
  useEffect(() => {
    if (activeView !== 'person-detail' || selectedMediaIds.length <= 1) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      const s = useBicasaStore.getState()
      if (
        lightboxMediaId ||
        pendingRemoveIds ||
        coverPickerOpen ||
        confirmRemoveOfflineRoot ||
        contextMenu ||
        s.settingsOpen ||
        s.searchOpen ||
        s.batchExportOpen ||
        s.pendingRenameMerge
      ) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      setSelectedMediaIds([])
      setSelectionAnchorId(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [
    activeView,
    selectedMediaIds.length,
    lightboxMediaId,
    pendingRemoveIds,
    coverPickerOpen,
    confirmRemoveOfflineRoot,
    contextMenu,
  ])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const targetOffset = useBicasaStore.getState().savedGridScrollOffset
    pendingScrollRestoreRef.current = targetOffset > 0 ? targetOffset : null
    el.scrollTop = targetOffset
    virtualizer.scrollToOffset(targetOffset)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView, activeFolderId, activePersonId])

  useEffect(() => {
    const targetOffset = pendingScrollRestoreRef.current
    if (targetOffset === null || isLoadingMedia || items.length === 0) return
    const rafId = window.requestAnimationFrame(() => {
      const el = scrollRef.current
      if (!el) return
      el.scrollTop = targetOffset
      virtualizer.scrollToOffset(targetOffset)
      pendingScrollRestoreRef.current = null
    })
    return () => window.cancelAnimationFrame(rafId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length, isLoadingMedia])

  // Ctrl/Cmd + Wheel zooms thumbnail size (linked to top toolbar slider) without browser zoom
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let lastStepAt = 0
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const now = Date.now()
      if (now - lastStepAt < 85) return
      lastStepAt = now
      const cur = useBicasaStore.getState().gridColumns
      if (e.deltaY < 0) {
        setGridColumns(cur - 1) // scroll up -> larger thumbnails (fewer cols)
      } else if (e.deltaY > 0) {
        setGridColumns(cur + 1) // scroll down -> smaller thumbnails (more cols)
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [setGridColumns])

  const paddingX = 16
  const gap = 8
  const cols = Math.max(3, Math.min(10, gridColumns))
  const usableWidth = Math.max(240, containerWidth - paddingX * 2)
  const tileWidth = (usableWidth - gap * (cols - 1)) / cols
  // Clean 4:3 darkroom tile ratio keeps rhythm calm and uniform
  const tileHeight = Math.round(tileWidth * 0.75)
  const filenameRowHeight = showFilenames ? 22 : 0
  const rowHeight = tileHeight + filenameRowHeight + gap

  const rows = useMemo(() => {
    const result: MediaItem[][] = []
    for (let i = 0; i < items.length; i += cols) {
      result.push(items.slice(i, i + cols))
    }
    return result
  }, [items, cols])

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 2,
    scrollMargin: headerOffset,
  })

  useEffect(() => {
    virtualizer.measure()
  }, [rowHeight, cols, headerOffset, virtualizer])

  // If user stepped to a different photo inside Lightbox and returned, gently bring it into view
  // only if it's outside the current viewport (if already visible, scrollTop doesn't move a pixel!)
  const prevLightboxIdRef = useRef<string | null>(lightboxMediaId)
  useEffect(() => {
    const wasOpen = prevLightboxIdRef.current !== null
    prevLightboxIdRef.current = lightboxMediaId
    if (wasOpen && lightboxMediaId === null && selectedMediaId) {
      const idx = items.findIndex((m) => m.id === selectedMediaId)
      if (idx >= 0) {
        const targetRow = Math.floor(idx / cols)
        virtualizer.scrollToIndex(targetRow, { align: 'auto' })
      }
    }
  }, [lightboxMediaId, selectedMediaId, items, cols, virtualizer])

  const activePerson =
    activeView === 'person-detail' && activePersonId
      ? persons.find((p) => p.id === activePersonId)
      : null

  const filterPersons =
    activeView === 'people-filter'
      ? personFilterIds
          .map((id) => persons.find((p) => p.id === id))
          .filter((p): p is NonNullable<typeof p> => Boolean(p))
      : []

  const openCoverPicker = () => {
    if (!activePerson || backendMode !== 'tauri') return
    setCoverPickerOpen(true)
    setCoverLoading(true)
    void backend
      .listPersonFaces(Number(activePerson.id), 80)
      .then((rows) => {
        setCoverCandidates(
          rows.map((r) => ({
            faceId: String(r.faceId),
            mediaId: String(r.mediaId),
            confidence: r.confidence,
            thumbUrl: bicasaFaceUrl(r.faceId),
          })),
        )
      })
      .catch(() => setCoverCandidates([]))
      .finally(() => setCoverLoading(false))
  }

  const activeFolder = activeView === 'folder' ? folders[activeFolderId] ?? null : null
  const activeRoot = activeFolder
    ? libraryRoots.find((r) => r.id === activeFolder.rootId) ?? null
    : null
  const activeRootStatus = activeRoot ? libraryRootStatuses[activeRoot.id] : undefined
  const isActiveRootOffline =
    activeView === 'folder' &&
    Boolean(activeRoot) &&
    (activeRootStatus === 'missing' || activeRootStatus === 'timeout')
  const childFolders = useMemo(() => {
    if (!activeFolder) return []
    return activeFolder.childrenIds
      .map((id) => folders[id])
      .filter((f): f is NonNullable<typeof f> => Boolean(f))
  }, [activeFolder, folders])
  const visibleChildFolders = useMemo(() => {
    if (subfoldersExpanded || childFolders.length <= SUBFOLDER_COLLAPSE_THRESHOLD) {
      return childFolders
    }
    return childFolders.slice(0, SUBFOLDER_COLLAPSE_THRESHOLD)
  }, [childFolders, subfoldersExpanded])
  const isAutoScanningHere = Boolean(
    activeFolder && autoScanningFolderId === activeFolder.id,
  )

  // Measure header area (partial-index banners + subfolder strip) so virtualizer scrollMargin stays exact
  useLayoutEffect(() => {
    const el = headerContainerRef.current
    if (!el) {
      setHeaderOffset(0)
      return
    }
    const sync = () => {
      const next = Math.round(el.offsetHeight)
      setHeaderOffset((prev) => (prev === next ? prev : next))
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [
    activeView,
    activeFolderId,
    activeRootStatus,
    visibleChildFolders.length,
    isAutoScanningHere,
    scanProgress,
  ])

  const videoCount = useMemo(
    () => items.filter((m) => m.mediaType === 'video').length,
    [items],
  )
  const favCount = useMemo(() => items.filter((m) => m.isFavorite).length, [items])
  const folderUnscannedCount = activeFolder?.unscannedSubtreeCount ?? 0
  const hasUnscannedInView =
    backendMode === 'tauri' &&
    ((activeView === 'folder' && folderUnscannedCount > 0) ||
      (activeView === 'all' && unscannedFolderCount > 0))
  const knownIndexedTotal =
    backendMode === 'tauri'
      ? activeView === 'folder' && activeFolder
        ? (activeFolder.subtreeMediaCount ?? items.length)
        : activeView === 'all'
          ? globalTotalMedia
          : activeView === 'favorites'
            ? globalFavoriteCount
            : items.length
      : items.length

  const handleOpen = (id: string) => {
    if (scrollRef.current) {
      setSavedGridScrollOffset(scrollRef.current.scrollTop)
    }
    openLightbox(id)
  }

  const executeRemoveFromPerson = async (ids: string[]) => {
    if (!activePerson || ids.length === 0 || isRemovingFromPerson) return
    setIsRemovingFromPerson(true)
    try {
      const ok = await batchRemoveMediaFromPerson(activePerson.id, ids)
      if (ok) {
        setSelectedMediaIds([])
        setSelectionAnchorId(null)
        setPendingRemoveIds(null)
      }
    } finally {
      setIsRemovingFromPerson(false)
    }
  }

  const requestRemoveFromPerson = (ids: string[]) => {
    if (ids.length === 0) return
    if (ids.length === 1) {
      void executeRemoveFromPerson(ids)
    } else {
      setPendingRemoveIds(ids)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Optional Person Album mini-header */}
      {activePerson && (() => {
        const activePersonDisplayName = localizePersonName(activePerson.name, activePerson.isUnnamed, t)
        return (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/55 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-3">
            {activePerson.coverAvatarUrl ? (
              <img
                src={activePerson.coverAvatarUrl}
                alt={activePersonDisplayName}
                className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-[var(--border-subtle)]"
              />
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[11px] text-[var(--text-muted)]">
                {t('grid.personShort')}
              </div>
            )}
            <div className="min-w-0">
              {isRenamingPerson ? (
                <PersonNameCombobox
                  inputId="album-person-rename-input"
                  inputName="albumPersonName"
                  value={personNameDraft}
                  onChange={setPersonNameDraft}
                  excludePersonId={activePerson.id}
                  allowEmptySubmit={!activePerson.isUnnamed}
                  createRowMode="name"
                  dropdownMode="portal"
                  autoCancelOnBlur
                  autoFocus
                  placeholder={t('grid.personNamePlaceholder')}
                  submitTitle={t('grid.saveNameTitle')}
                  className="w-52"
                  onSubmitText={(val) => {
                    const trimmed = val.trim()
                    if (trimmed || !activePerson.isUnnamed) {
                      if (activePerson.isUnnamed || trimmed !== activePerson.name) {
                        renamePerson(activePerson.id, trimmed)
                      }
                    }
                    setIsRenamingPerson(false)
                  }}
                  onSelectPerson={(cand) => {
                    renamePerson(activePerson.id, cand.name, { preferredTargetId: cand.id })
                    setIsRenamingPerson(false)
                  }}
                  onCancel={() => setIsRenamingPerson(false)}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setPersonNameDraft(activePerson.isUnnamed ? '' : activePerson.name)
                    setIsRenamingPerson(true)
                  }}
                  title={activePerson.isUnnamed ? t('grid.clickToName') : t('grid.clickToRename')}
                  className={cn(
                    'group/title inline-flex max-w-full items-center gap-1.5 text-[14px] font-semibold cursor-text',
                    activePerson.isUnnamed
                      ? 'italic text-[var(--text-secondary)] underline decoration-[var(--border-strong)] decoration-dashed underline-offset-4 hover:text-[var(--text-primary)]'
                      : 'text-[var(--text-primary)] hover:text-[var(--accent-text)]',
                  )}
                >
                  <span className="truncate">{activePersonDisplayName}</span>
                  <Pencil className="h-3 w-3 shrink-0 text-[var(--text-muted)] opacity-60 transition-opacity group-hover/title:opacity-100" />
                </button>
              )}
              <div className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                {t('grid.personMediaCount', { count: items.length.toLocaleString() })}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {selectedMediaIds.length > 0 ? (
              <>
                <span className="tabular-nums text-[12px] text-[var(--text-secondary)]">
                  {t('grid.selectedCount', { count: selectedMediaIds.length })}
                </span>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={isRemovingFromPerson}
                  onClick={() => requestRemoveFromPerson(selectedMediaIds)}
                >
                  <UserMinus className="h-3 w-3" />
                  {t('grid.removeFromPersonButton', { name: activePersonDisplayName })}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSelectedMediaIds([])
                    setSelectionAnchorId(null)
                  }}
                >
                  {t('grid.clearSelection')}
                </Button>
              </>
            ) : (
              backendMode === 'tauri' && (
                <button
                  type="button"
                  onClick={openCoverPicker}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <ImageIcon className="h-3 w-3" />
                  {t('grid.changeCover')}
                </button>
              )
            )}
          </div>
        </div>
        )
      })()}

      {/* Optional Multi-Person AND/OR Filter Header */}
      {activeView === 'people-filter' && filterPersons.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/55 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex -space-x-2 shrink-0">
              {filterPersons.slice(0, 5).map((p) => {
                const label = localizePersonName(p.name, p.isUnnamed, t)
                return p.coverAvatarUrl ? (
                  <img
                    key={p.id}
                    src={p.coverAvatarUrl}
                    alt={label}
                    className="h-8 w-8 rounded-full object-cover ring-2 ring-[var(--bg-sidebar)]"
                  />
                ) : null
              })}
            </div>
            <div className="min-w-0">
              <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                {filterPersons
                  .map((p) => localizePersonName(p.name, p.isUnnamed, t))
                  .join(personFilterMode === 'and' ? ' ∩ ' : ' ∪ ')}
              </div>
              <div className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                {t('grid.filterTotalItems', {
                  mode: personFilterMode === 'and' ? t('grid.filterModeAnd') : t('grid.filterModeOr'),
                  count: items.length.toLocaleString(),
                })}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
              <button
                type="button"
                onClick={() => setPersonFilterMode('and')}
                className={cn(
                  'whitespace-nowrap rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  personFilterMode === 'and'
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                {t('grid.filterBtnAnd')}
              </button>
              <button
                type="button"
                onClick={() => setPersonFilterMode('or')}
                className={cn(
                  'whitespace-nowrap rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  personFilterMode === 'or'
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                {t('grid.filterBtnOr')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Virtualized Grid Viewport */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const now = Date.now()
          if (now - lastScrollSaveRef.current >= 120) {
            lastScrollSaveRef.current = now
            setSavedGridScrollOffset(e.currentTarget.scrollTop)
          }
          if (backendMode === 'tauri' && pauseAiOnBrowse) {
            if (now - lastBrowseNotifyRef.current >= 500) {
              lastBrowseNotifyRef.current = now
              void backend.notifyUserBrowsingActivity().catch(() => {})
            }
          }
        }}
        className="relative flex-1 overflow-y-scroll overflow-x-hidden"
      >
        {/* Opaque, layer-isolated header block measured into virtualizer scrollMargin (prevents WebView2 black gaps) */}
        <div
          ref={headerContainerRef}
          className="relative z-[1] flow-root bg-[var(--bg-canvas)]"
        >
          {/* Offline / Missing Library Root Banner */}
          {isActiveRootOffline && activeRoot && (
            <div className="mx-4 mt-3 flex flex-col gap-3 rounded-[10px] border border-[var(--warning-border)] bg-[var(--warning-soft)] px-4 py-3 text-[12px] sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning-text)]" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold text-[var(--warning-text)]">
                    {activeRootStatus === 'timeout'
                      ? t('grid.offlineTimeoutTitle')
                      : t('grid.offlineMissingTitle')}
                  </div>
                  <p className="text-[var(--text-primary)]/90 leading-relaxed">
                    {activeRootStatus === 'timeout'
                      ? t('grid.offlineTimeoutDesc', { path: activeRoot.path })
                      : t('grid.offlineMissingDesc', { path: activeRoot.path })}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  variant="default"
                  size="sm"
                  disabled={isCheckingRoots}
                  onClick={() => void recheckLibraryRoots()}
                >
                  <RefreshCw className={cn('h-3 w-3', isCheckingRoots && 'animate-spin')} />
                  {t('grid.offlineRecheckBtn')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={async () => {
                    const picked = await pickDirectoryDialog(
                      t('settings.relocateRootDialogTitleNamed', { name: activeRoot.label }),
                    )
                    if (picked) {
                      await relocateLibraryRoot(activeRoot.id, picked)
                    }
                  }}
                >
                  <FolderOpen className="h-3 w-3" />
                  {t('grid.offlineRelocateBtn')}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setConfirmRemoveOfflineRoot(true)}
                >
                  <Trash2 className="h-3 w-3" />
                  {t('grid.offlineRemoveBtn')}
                </Button>
              </div>
            </div>
          )}
          {/* All-Media Partial Index Hint (explains why only scanned folders appear until indexed) */}
          {activeView === 'all' &&
            backendMode === 'tauri' &&
            unscannedFolderCount > 0 && (
              <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3.5 py-2 text-[12px]">
                <span className="text-[var(--text-secondary)]">
                  {scanProgress
                    ? t('grid.allPartialScanning', {
                        scanned: scanProgress.scannedFolders,
                        total: scanProgress.totalKnownFolders,
                        indexed: scanProgress.indexedMedia,
                      })
                    : t('grid.allPartialHint', {
                        count: items.length,
                        unscanned: unscannedFolderCount,
                      })}
                </span>
                {!scanProgress && libraryRoots.length > 0 && (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => startIndexRoot(libraryRoots[0].id)}
                  >
                    <RefreshCw className="h-3 w-3" />
                    {t('grid.startFullIndex')}
                  </Button>
                )}
              </div>
            )}

          {/* Honest Partial-Index Hint for Folder View */}
          {activeView === 'folder' &&
            backendMode === 'tauri' &&
            activeFolder &&
            folderUnscannedCount > 0 &&
            !isAutoScanningHere &&
            !scanProgress && (
              <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3.5 py-2 text-[12px]">
                <span className="text-[var(--text-secondary)]">
                  {t('grid.folderPartialHint', {
                    unscanned: folderUnscannedCount,
                    gentleSuffix: gentleBgIndex ? t('grid.gentleIndexSuffix') : '',
                  })}
                </span>
                <Button
                  variant="default"
                  size="sm"
                  onClick={() =>
                    activeFolder.parentId === null
                      ? startIndexRoot(activeFolder.rootId)
                      : scanFolderSubtreeNow(activeFolder.id)
                  }
                >
                  <RefreshCw className="h-3 w-3" />
                  {t('grid.scanNow')}
                </Button>
              </div>
            )}

          {/* Subfolder Navigation Cards Strip (always visible when current folder has subfolders) */}
          {childFolders.length > 0 && (
            <div className="px-4 pt-4 pb-2 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  {t('grid.subfolders', { count: childFolders.length })}
                </span>
                <div className="flex items-center gap-2">
                  {isAutoScanningHere && (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      {t('grid.autoLoadingSubfolders')}
                    </span>
                  )}
                  {childFolders.length > SUBFOLDER_COLLAPSE_THRESHOLD && (
                    <button
                      type="button"
                      onClick={() => setSubfoldersExpanded((v) => !v)}
                      className="inline-flex h-6 items-center gap-1 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      {subfoldersExpanded ? (
                        <>
                          <ChevronUp className="h-3 w-3" />
                          {t('grid.collapseSubfolders')}
                        </>
                      ) : (
                        <>
                          <ChevronDown className="h-3 w-3" />
                          {t('grid.expandAllSubfolders', { count: childFolders.length })}
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
                {visibleChildFolders.map((child) => (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => navigateToFolder(child.id)}
                    className="group flex items-center gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-2 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                    title={child.fullPath}
                  >
                    <Folder className="h-4 w-4 shrink-0 text-[var(--accent-text)] opacity-85 group-hover:opacity-100" />
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--text-primary)]">
                      {child.name}
                    </span>
                    {backendMode === 'tauri' && !child.lastScannedAt ? (
                      <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                        {t('grid.unscanned')}
                      </span>
                    ) : (child.subtreeMediaCount ?? child.directMediaCount ?? 0) > 0 ? (
                      <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                        {child.subtreeMediaCount ?? child.directMediaCount}
                        {backendMode === 'tauri' && (child.unscannedSubtreeCount ?? 0) > 0 ? '+' : ''}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {items.length === 0 ? (
          isAutoScanningHere ? (
            <div className="flex flex-col items-center justify-center gap-2 py-20 text-center text-[var(--text-muted)]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
              <p className="text-[13px] font-medium text-[var(--text-secondary)]">
                {t('grid.scanningSubfolders')}
              </p>
            </div>
          ) : childFolders.length > 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center text-[var(--text-muted)]">
              <p className="text-[13px] text-[var(--text-secondary)]">
                {t('grid.emptyFolderWithSubfolders')}
              </p>
              {backendMode === 'tauri' && activeFolder && (
                activeFolder.parentId === null ? (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => startIndexRoot(activeFolder.rootId)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('sidebar.scanRootAllButton', { label: activeFolder.name })}
                  </Button>
                ) : (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => scanFolderSubtreeNow(activeFolder.id)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('grid.scanAllSubfolders', { name: activeFolder.name })}
                  </Button>
                )
              )}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[var(--text-muted)]">
              <p className="text-[14px] font-medium text-[var(--text-secondary)]">
                {t('grid.emptyTitle')}
              </p>
              <p className="text-[12px]">
                {t('grid.emptyHintPrefix')}{' '}
                <kbd className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5">Ctrl+K</kbd>{' '}
                {t('grid.emptyHintSuffix')}
              </p>
            </div>
          )
        ) : (
          <div
            className="relative w-full"
            style={{ height: `${virtualizer.getTotalSize() + paddingX * 2}px` }}
          >
            {virtualizer.getVirtualItems().map((vRow) => {
              const rowItems = rows[vRow.index]
              return (
                <div
                  key={vRow.key}
                  className="absolute left-0 right-0 flex"
                  style={{
                    top: `${paddingX + vRow.start - virtualizer.options.scrollMargin}px`,
                    paddingLeft: `${paddingX}px`,
                    paddingRight: `${paddingX}px`,
                    gap: `${gap}px`,
                    height: `${rowHeight - gap}px`,
                  }}
                >
                  {rowItems.map((item, colIdx) => {
                    const isMultiChecked =
                      activeView === 'person-detail' && selectedMediaIds.includes(item.id)
                    const isSelected =
                      activeView === 'person-detail'
                        ? selectedMediaIds.length > 0
                          ? isMultiChecked
                          : selectedMediaId === item.id
                        : selectedMediaId === item.id
                    const recipe = editRecipes[item.id]
                    const isEdited = hasCropChanges(recipe)
                    const isSpecialFormat = isSpecialMediaExt(item.ext)
                    const flatIndex = vRow.index * cols + colIdx
                    const prioritizedThumbUrl = appendPriority(item.thumbUrl, flatIndex)
                    const editedStyle =
                      backendMode === 'mock' && isEdited && recipe
                        ? {
                            transform: `rotate(${recipe.rotate90 + recipe.straightenDeg}deg) scale(${Math.max(1.04, 1 / Math.max(recipe.w, recipe.h))})`,
                          }
                        : undefined

                    return (
                      <div
                        key={item.id}
                        style={{ width: `${tileWidth}px` }}
                        className="group flex shrink-0 flex-col cursor-pointer"
                        onClick={(e) => {
                          if (activeView === 'person-detail') {
                            if (e.shiftKey) {
                              const clickedIdx = items.findIndex((m) => m.id === item.id)
                              const anchorIdx = selectionAnchorId
                                ? items.findIndex((m) => m.id === selectionAnchorId)
                                : -1
                              if (clickedIdx >= 0 && anchorIdx >= 0) {
                                const start = Math.min(anchorIdx, clickedIdx)
                                const end = Math.max(anchorIdx, clickedIdx)
                                setSelectedMediaIds(items.slice(start, end + 1).map((m) => m.id))
                              } else {
                                setSelectedMediaIds([item.id])
                                setSelectionAnchorId(item.id)
                              }
                            } else if (e.ctrlKey || e.metaKey) {
                              setSelectedMediaIds((prev) =>
                                prev.includes(item.id)
                                  ? prev.filter((id) => id !== item.id)
                                  : [...prev, item.id],
                              )
                              setSelectionAnchorId(item.id)
                            } else {
                              setSelectedMediaIds([item.id])
                              setSelectionAnchorId(item.id)
                            }
                          }
                          setSelectedMediaId(item.id)
                        }}
                        onDoubleClick={() => handleOpen(item.id)}
                        onPointerDown={(e) => {
                          if (backendMode !== 'tauri' || e.button !== 0) return
                          if ((e.target as HTMLElement).closest('button')) return
                          dragPendingRef.current = {
                            id: item.id,
                            startX: e.clientX,
                            startY: e.clientY,
                          }
                        }}
                        onPointerMove={(e) => {
                          const pending = dragPendingRef.current
                          if (!pending || pending.id !== item.id || e.buttons !== 1) return
                          const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY)
                          if (dist > 8) {
                            dragPendingRef.current = null
                            void backend.startFileDrag(Number(item.id)).catch(() => {})
                          }
                        }}
                        onPointerUp={() => {
                          dragPendingRef.current = null
                        }}
                        onPointerCancel={() => {
                          dragPendingRef.current = null
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          if (activeView === 'person-detail') {
                            if (selectedMediaIds.includes(item.id) && selectedMediaIds.length > 1) {
                              // Preserve existing multi-selection when right-clicking a selected item
                            } else {
                              setSelectedMediaIds([item.id])
                              setSelectionAnchorId(item.id)
                              setSelectedMediaId(item.id)
                            }
                          } else {
                            setSelectedMediaId(item.id)
                          }
                          setContextMenu({ item, x: e.clientX, y: e.clientY })
                        }}
                      >
                        {/* Borderless photo tile (4px radius per DESIGN.md) */}
                        <div
                          className={cn(
                            'relative overflow-hidden rounded-[4px] bg-[var(--bg-tile-placeholder)] transition-shadow duration-120',
                            isSelected
                              ? 'ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-canvas)]'
                              : 'hover:ring-1 hover:ring-[var(--border-strong)]',
                          )}
                          style={{ height: `${tileHeight}px` }}
                        >
                          <ThumbnailImage
                            src={prioritizedThumbUrl}
                            alt={item.filename}
                            editedStyle={editedStyle}
                          />

                          {/* Top-left multi-select check & subtle edited indicator (non-overlapping) */}
                          {(isMultiChecked || isEdited) && (
                            <div className="absolute left-1.5 top-1.5 flex items-center gap-1">
                              {isMultiChecked && (
                                <div
                                  className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-sm ring-1 ring-white/40"
                                  aria-hidden="true"
                                >
                                  <Check className="h-3 w-3 stroke-[2.5]" />
                                </div>
                              )}
                              {isEdited && (
                                <div
                                  className="flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-white/90 backdrop-blur-sm"
                                  title={t('grid.editedBadgeTitle')}
                                >
                                  <Crop className="h-2.5 w-2.5" />
                                </div>
                              )}
                            </div>
                          )}

                          {/* Top-right favorite toggle (visible if fav or hovered) */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleFavorite(item.id)
                            }}
                            className={cn(
                              'absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm transition-opacity duration-120 cursor-pointer',
                              item.isFavorite
                                ? 'opacity-100 text-[var(--danger)]'
                                : 'opacity-0 text-white/80 hover:text-white group-hover:opacity-100',
                            )}
                            aria-label={t('grid.toggleFavorite')}
                          >
                            <Heart className={cn('h-3 w-3', item.isFavorite && 'fill-current')} />
                          </button>

                          {/* Bottom-right video play pill (no video extension badge) / static special image format badge */}
                          {(item.mediaType === 'video' || isSpecialFormat) && (
                            <div className="pointer-events-none absolute bottom-1.5 right-1.5 flex items-center gap-1">
                              {item.mediaType === 'video' ? (
                                <span
                                  className={cn(
                                    'tabular-nums inline-flex items-center justify-center rounded-[4px] bg-black/70 text-white backdrop-blur-sm',
                                    item.durationMs ? 'gap-1 px-1.5 py-0.5 text-[11px] font-semibold' : 'h-5 w-5',
                                  )}
                                >
                                  <Play className="h-2.5 w-2.5 fill-current" />
                                  {item.durationMs ? formatDuration(item.durationMs) : null}
                                </span>
                              ) : (
                                <span className="rounded-[4px] bg-black/68 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white/90 backdrop-blur-sm">
                                  {getExtensionLabel(item.ext)}
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Optional single-line truncated filename */}
                        {showFilenames && (
                          <div className="mt-1 truncate px-0.5 text-[11px] text-[var(--text-secondary)]">
                            {item.filename}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Minimal Bottom Status Bar */}
      <footer className="chrome-select-none flex h-7 shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/80 px-3.5 text-[11px] text-[var(--text-muted)]">
        <div className="flex items-center gap-3 tabular-nums">
          <span>
            {t('grid.statusItems', {
              count: `${items.length}${hasUnscannedInView ? '+' : ''}`,
            })}
          </span>
          {knownIndexedTotal > items.length && (
            <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
              {items.length >= MAX_MEDIA_LOAD_LIMIT || mediaLoadLimit >= MAX_MEDIA_LOAD_LIMIT ? (
                <span>
                  {t('grid.statusIndexedLimit', {
                    total: knownIndexedTotal,
                    limit: MAX_MEDIA_LOAD_LIMIT.toLocaleString(),
                  })}
                </span>
              ) : (
                <>
                  {t('grid.statusIndexedTotal', { total: knownIndexedTotal })}
                  <button
                    type="button"
                    onClick={() => void loadAllMediaInView(knownIndexedTotal)}
                    className="inline-flex h-5 items-center rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                  >
                    {t('grid.loadAll')}
                  </button>
                </>
              )}
            </span>
          )}
          {videoCount > 0 && <span>{t('grid.statusVideos', { count: videoCount })}</span>}
          {favCount > 0 && <span>{t('grid.statusFavorites', { count: favCount })}</span>}
        </div>
        <div className="hidden items-center gap-3 sm:flex">
          <span>{t('grid.statusHintOpen')}</span>
          <span>
            {t('grid.statusHintInfoPrefix')}{' '}
            <kbd className="rounded bg-[var(--bg-chip)] px-1 py-0.5 font-sans text-[10px]">i</kbd>{' '}
            {t('grid.statusHintInfoSuffix')}
          </span>
        </div>
      </footer>

      {contextMenu && (
        <MediaContextMenu
          item={contextMenu.item}
          x={contextMenu.x}
          y={contextMenu.y}
          personRemovalContext={
            activeView === 'person-detail' && activePerson
              ? (() => {
                  const targetIds =
                    selectedMediaIds.includes(contextMenu.item.id) && selectedMediaIds.length > 1
                      ? selectedMediaIds
                      : [contextMenu.item.id]
                  const displayName = localizePersonName(
                    activePerson.name,
                    activePerson.isUnnamed,
                    t,
                  )
                  return {
                    personName: displayName,
                    count: targetIds.length,
                    onRemove: () => requestRemoveFromPerson(targetIds),
                  }
                })()
              : undefined
          }
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* Multi-photo Remove From Person Confirmation Dialog */}
      <Dialog
        open={Boolean(pendingRemoveIds && activePerson)}
        onOpenChange={(open) => {
          if (!open && !isRemovingFromPerson) setPendingRemoveIds(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('grid.removeFromPersonConfirmTitle', {
                count: pendingRemoveIds?.length ?? 0,
                name: activePerson
                  ? localizePersonName(activePerson.name, activePerson.isUnnamed, t)
                  : '',
              })}
            </DialogTitle>
            <DialogDescription>
              {t('grid.removeFromPersonConfirmDesc')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-end gap-2 px-5 pb-5">
            <Button
              variant="default"
              size="md"
              disabled={isRemovingFromPerson}
              onClick={() => setPendingRemoveIds(null)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              size="md"
              disabled={isRemovingFromPerson}
              onClick={() => {
                if (pendingRemoveIds) {
                  void executeRemoveFromPerson(pendingRemoveIds)
                }
              }}
            >
              {isRemovingFromPerson ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UserMinus className="h-3.5 w-3.5" />
              )}
              {t('grid.removeFromPersonConfirmBtn')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Offline Library Root Remove Confirmation Dialog */}
      <Dialog
        open={confirmRemoveOfflineRoot && Boolean(activeRoot)}
        onOpenChange={setConfirmRemoveOfflineRoot}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('grid.offlineRemoveConfirmTitle')}</DialogTitle>
            <DialogDescription>
              {t('grid.offlineRemoveConfirmDesc', { path: activeRoot?.path ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-end gap-2 px-5 pb-5">
            <Button
              variant="default"
              size="md"
              onClick={() => setConfirmRemoveOfflineRoot(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              size="md"
              onClick={() => {
                if (activeRoot) {
                  setConfirmRemoveOfflineRoot(false)
                  void removeLibraryRoot(activeRoot.id)
                }
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('grid.offlineRemoveConfirmBtn')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Cover Avatar Picker Dialog */}
      <Dialog open={coverPickerOpen} onOpenChange={setCoverPickerOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t('grid.coverPickerTitle', {
                name: activePerson
                  ? localizePersonName(activePerson.name, activePerson.isUnnamed, t)
                  : '',
              })}
            </DialogTitle>
            <DialogDescription>
              {t('grid.coverPickerDesc')}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5">
            {coverLoading ? (
              <div className="flex items-center justify-center py-10 text-[12px] text-[var(--text-muted)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent)]" />
                {t('grid.loadingFaces')}
              </div>
            ) : coverCandidates.length === 0 ? (
              <div className="py-10 text-center text-[12px] text-[var(--text-muted)]">
                {t('grid.noCandidateAvatars')}
              </div>
            ) : (
              <div className="grid max-h-72 grid-cols-4 gap-3 overflow-y-auto p-1 sm:grid-cols-5">
                {coverCandidates.map((cand) => {
                  const isCurrent = activePerson?.coverFaceId === cand.faceId
                  return (
                    <button
                      key={cand.faceId}
                      type="button"
                      onClick={() => {
                        if (activePerson) {
                          void setPersonCoverFace(activePerson.id, cand.faceId)
                        }
                        setCoverPickerOpen(false)
                      }}
                      className={cn(
                        'relative aspect-square overflow-hidden rounded-full bg-[var(--bg-canvas)] ring-2 transition-transform hover:scale-105 cursor-pointer',
                        isCurrent ? 'ring-[var(--accent)]' : 'ring-[var(--border-subtle)] hover:ring-[var(--accent)]/60',
                      )}
                      title={t('grid.candidateAvatarTitle', { pct: Math.round(cand.confidence * 100) })}
                    >
                      <img
                        src={cand.thumbUrl}
                        alt={t('grid.candidateAvatarAlt')}
                        className="h-full w-full object-cover"
                      />
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
