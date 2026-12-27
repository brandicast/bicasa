import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronDown, ChevronUp, Crop, Folder, Heart, Loader2, Play, RefreshCw, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MediaContextMenu } from '@/components/MediaContextMenu'
import { backend } from '@/lib/backend'
import { cn, formatDuration, getExtensionLabel, hasCropChanges, isSpecialMediaExt } from '@/lib/utils'
import { MAX_MEDIA_LOAD_LIMIT, useBicasaStore } from '@/stores/useBicasaStore'
import type { MediaItem } from '@/types/bicasa'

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
  hasFaces,
  editedStyle,
}: {
  src: string
  alt: string
  hasFaces: boolean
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
          'h-full w-full object-cover transition-[opacity,transform] duration-150 ease-out group-hover:scale-[1.015]',
          hasFaces ? 'object-[50%_24%]' : 'object-center',
          loaded ? 'opacity-100' : 'opacity-0',
        )}
        style={editedStyle}
      />
    </>
  )
}

export function PhotoGrid({ items }: PhotoGridProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerContainerRef = useRef<HTMLDivElement>(null)
  const dragPendingRef = useRef<{ id: string; startX: number; startY: number } | null>(null)
  const lastBrowseNotifyRef = useRef(0)
  const [containerWidth, setContainerWidth] = useState(960)
  const [headerOffset, setHeaderOffset] = useState(0)
  const [subfoldersExpanded, setSubfoldersExpanded] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ item: MediaItem; x: number; y: number } | null>(null)

  const gridColumns = useBicasaStore((s) => s.gridColumns)
  const showFilenames = useBicasaStore((s) => s.showFilenames)
  const selectedMediaId = useBicasaStore((s) => s.selectedMediaId)
  const editRecipes = useBicasaStore((s) => s.editRecipes)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const activePersonId = useBicasaStore((s) => s.activePersonId)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const folders = useBicasaStore((s) => s.folders)
  const libraryRoots = useBicasaStore((s) => s.libraryRoots)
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

  const setSelectedMediaId = useBicasaStore((s) => s.setSelectedMediaId)
  const setGridColumns = useBicasaStore((s) => s.setGridColumns)
  const openLightbox = useBicasaStore((s) => s.openLightbox)
  const toggleFavorite = useBicasaStore((s) => s.toggleFavorite)
  const setSavedGridScrollOffset = useBicasaStore((s) => s.setSavedGridScrollOffset)
  const navigateToPeople = useBicasaStore((s) => s.navigateToPeople)
  const navigateToFolder = useBicasaStore((s) => s.navigateToFolder)
  const startIndexRoot = useBicasaStore((s) => s.startIndexRoot)
  const scanFolderSubtreeNow = useBicasaStore((s) => s.scanFolderSubtreeNow)
  const loadAllMediaInView = useBicasaStore((s) => s.loadAllMediaInView)

  // Track container width smoothly with ResizeObserver
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setContainerWidth(entry.contentRect.width)
        }
      }
    })
    observer.observe(el)
    setContainerWidth(el.clientWidth || 960)
    return () => observer.disconnect()
  }, [])

  // Reset subfolder expansion & scroll to top whenever switching folders or library views
  // (Returning from Lightbox never unmounts PhotoGrid, so scrollTop stays exact to the pixel!)
  useEffect(() => {
    setSubfoldersExpanded(false)
  }, [activeFolderId])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = 0
    virtualizer.scrollToOffset(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView, activeFolderId, activePersonId])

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

  const activeFolder = activeView === 'folder' ? folders[activeFolderId] ?? null : null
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
  }, [activeView, activeFolderId, visibleChildFolders.length, isAutoScanningHere, scanProgress])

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

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Optional Person Album mini-header */}
      {activePerson && (
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/55 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <img
              src={activePerson.coverAvatarUrl}
              alt={activePerson.name}
              className="h-10 w-10 rounded-full object-cover ring-1 ring-[var(--border-subtle)]"
            />
            <div>
              <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                {activePerson.name}
              </div>
              <div className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                共找到 {items.length} 個包含此人物的項目
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={navigateToPeople}
            className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            返回人物牆
          </button>
        </div>
      )}

      {/* Virtualized Grid Viewport */}
      <div
        ref={scrollRef}
        onScroll={() => {
          if (backendMode === 'tauri' && pauseAiOnBrowse) {
            const now = Date.now()
            if (now - lastBrowseNotifyRef.current >= 500) {
              lastBrowseNotifyRef.current = now
              void backend.notifyUserBrowsingActivity().catch(() => {})
            }
          }
        }}
        className="relative flex-1 overflow-y-auto overflow-x-hidden"
      >
        {/* Opaque, layer-isolated header block measured into virtualizer scrollMargin (prevents WebView2 black gaps) */}
        <div
          ref={headerContainerRef}
          className="relative z-[1] flow-root bg-[var(--bg-canvas)]"
        >
          {/* All-Media Partial Index Hint (explains why only scanned folders appear until indexed) */}
          {activeView === 'all' &&
            backendMode === 'tauri' &&
            unscannedFolderCount > 0 && (
              <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3.5 py-2 text-[12px]">
                <span className="text-[var(--text-secondary)]">
                  {scanProgress
                    ? `背景建立索引中：已掃描 ${scanProgress.scannedFolders} / ${scanProgress.totalKnownFolders} 個資料夾（已索引 ${scanProgress.indexedMedia} 筆）…`
                    : `目前顯示已索引的 ${items.length} 個項目（尚有 ${unscannedFolderCount} 個資料夾未掃描）`}
                </span>
                {!scanProgress && libraryRoots.length > 0 && (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => startIndexRoot(libraryRoots[0].id)}
                  >
                    <RefreshCw className="h-3 w-3" />
                    背景建立完整索引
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
                  {`目前僅顯示已掃描的部分項目（尚有 ${folderUnscannedCount} 個子資料夾未掃描${gentleBgIndex ? ' · 背景索引中' : ''}）`}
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
                  立即完整掃描
                </Button>
              </div>
            )}

          {/* Subfolder Navigation Cards Strip (always visible when current folder has subfolders) */}
          {childFolders.length > 0 && (
            <div className="px-4 pt-4 pb-2 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  子資料夾 ({childFolders.length})
                </span>
                <div className="flex items-center gap-2">
                  {isAutoScanningHere && (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      正在自動載入子資料夾照片…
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
                          收合子資料夾
                        </>
                      ) : (
                        <>
                          <ChevronDown className="h-3 w-3" />
                          展開全部 ({childFolders.length})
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
                        未掃描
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
                正在掃描子資料夾中的照片…
              </p>
            </div>
          ) : childFolders.length > 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center text-[var(--text-muted)]">
              <p className="text-[13px] text-[var(--text-secondary)]">
                此目錄本身沒有直接存放照片。請點選上方子資料夾瀏覽，或一次建立全部索引。
              </p>
              {backendMode === 'tauri' && activeFolder && (
                activeFolder.parentId === null ? (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => startIndexRoot(activeFolder.rootId)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    掃描「{activeFolder.name}」全部子目錄
                  </Button>
                ) : (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => scanFolderSubtreeNow(activeFolder.id)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    掃描「{activeFolder.name}」所有子資料夾
                  </Button>
                )
              )}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[var(--text-muted)]">
              <p className="text-[14px] font-medium text-[var(--text-secondary)]">
                此檢視目前沒有媒體項目
              </p>
              <p className="text-[12px]">
                切換資料夾，或按 <kbd className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5">Ctrl+K</kbd> 搜尋其他照片。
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
                    const isSelected = selectedMediaId === item.id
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
                        onClick={() => setSelectedMediaId(item.id)}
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
                          setSelectedMediaId(item.id)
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
                            hasFaces={item.faces.length > 0}
                            editedStyle={editedStyle}
                          />

                          {/* Top-left subtle edited indicator */}
                          {isEdited && (
                            <div
                              className="absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-white/90 backdrop-blur-sm"
                              title="已套用非破壞性裁切"
                            >
                              <Crop className="h-2.5 w-2.5" />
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
                                ? 'opacity-100 text-rose-400'
                                : 'opacity-0 text-white/80 hover:text-white group-hover:opacity-100',
                            )}
                            aria-label="切換收藏"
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
            {items.length}
            {hasUnscannedInView ? '+' : ''} 個項目
          </span>
          {knownIndexedTotal > items.length && (
            <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
              {items.length >= MAX_MEDIA_LOAD_LIMIT || mediaLoadLimit >= MAX_MEDIA_LOAD_LIMIT ? (
                <span>
                  （共 {knownIndexedTotal} 個已索引 · 已達單次顯示上限 {MAX_MEDIA_LOAD_LIMIT.toLocaleString()}）
                </span>
              ) : (
                <>
                  （共 {knownIndexedTotal} 個已索引）
                  <button
                    type="button"
                    onClick={() => void loadAllMediaInView(knownIndexedTotal)}
                    className="inline-flex h-5 items-center rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors cursor-pointer"
                  >
                    載入全部
                  </button>
                </>
              )}
            </span>
          )}
          {videoCount > 0 && <span>{videoCount} 部影片</span>}
          {favCount > 0 && <span>{favCount} 個收藏</span>}
        </div>
        <div className="hidden items-center gap-3 sm:flex">
          <span>雙擊或按 Enter 開啟檢視</span>
          <span>按 <kbd className="rounded bg-[var(--bg-chip)] px-1 py-0.5 font-sans text-[10px]">i</kbd> 開啟資訊面板</span>
        </div>
      </footer>

      {contextMenu && (
        <MediaContextMenu
          item={contextMenu.item}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  )
}
