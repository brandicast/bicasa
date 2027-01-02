import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderHeart,
  FolderOpen,
  Heart,
  Images,
  Palette,
  Pause,
  Play,
  RefreshCw,
  ScanFace,
  Settings,
  Sparkles,
  Square,
  Users,
  HardDrive,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { BICASA_THEMES, getLocalizedThemeName } from '@/lib/themes'
import { useT } from '@/i18n'
import { pickDirectoryDialog } from '@/lib/backend'
import { cn } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'

function countItemsInSubtree(
  folderId: string,
  folders: Record<string, { childrenIds: string[] }>,
  directCounts: Map<string, number>,
): number {
  let total = directCounts.get(folderId) ?? 0
  const node = folders[folderId]
  if (node) {
    for (const childId of node.childrenIds) {
      total += countItemsInSubtree(childId, folders, directCounts)
    }
  }
  return total
}

interface TrailHighlightInfo {
  trailIdSet: Set<string>
  targetId: string | null
  deepestVisibleId: string | null
  relativeSubpathById: Map<string, string>
}

interface TreeRowProps {
  folderId: string
  depth: number
  directCounts: Map<string, number>
  trailInfo: TrailHighlightInfo
}

function FolderTreeRow({ folderId, depth, directCounts, trailInfo }: TreeRowProps) {
  const t = useT()
  const backendMode = useBicasaStore((s) => s.backendMode)
  const folder = useBicasaStore((s) => s.folders[folderId])
  const folders = useBicasaStore((s) => s.folders)
  const libraryRootStatuses = useBicasaStore((s) => s.libraryRootStatuses)
  const expandedFolders = useBicasaStore((s) => s.expandedFolders)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const refreshingFolderId = useBicasaStore((s) => s.refreshingFolderId)
  const toggleFolderExpanded = useBicasaStore((s) => s.toggleFolderExpanded)
  const navigateToFolder = useBicasaStore((s) => s.navigateToFolder)
  const refreshFolder = useBicasaStore((s) => s.refreshFolder)
  const startIndexRoot = useBicasaStore((s) => s.startIndexRoot)
  const recheckLibraryRoots = useBicasaStore((s) => s.recheckLibraryRoots)
  const relocateLibraryRoot = useBicasaStore((s) => s.relocateLibraryRoot)
  const relocateFolder = useBicasaStore((s) => s.relocateFolder)
  const openFolderInExplorer = useBicasaStore((s) => s.openFolderInExplorer)
  const startFaceScan = useBicasaStore((s) => s.startFaceScan)
  const pushToast = useBicasaStore((s) => s.pushToast)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)

  useEffect(() => {
    if (!ctxMenu) return
    const close = () => setCtxMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', close)
    }
  }, [ctxMenu])

  if (!folder) return null

  const hasChildren =
    folder.childrenIds.length > 0 || Boolean(folder.hasSubfolders)
  const isExpanded = expandedFolders.includes(folder.id)
  const isActive = activeView === 'folder' && activeFolderId === folder.id
  const isRefreshing = refreshingFolderId === folder.id
  const isRoot = folder.parentId === null
  const owningRootStatus = libraryRootStatuses[folder.rootId]
  const isOwningRootOffline =
    owningRootStatus === 'missing' || owningRootStatus === 'timeout'
  const rootStatus = isRoot ? owningRootStatus : undefined
  const isRootOffline = isRoot && isOwningRootOffline
  const isOnTrail = trailInfo.trailIdSet.has(folder.id)
  const isTrailFocus = trailInfo.deepestVisibleId === folder.id
  const isTrailTarget = isTrailFocus && folder.id === trailInfo.targetId
  const isTrailAncestor = isOnTrail && !isTrailFocus
  const trailSubpath = trailInfo.relativeSubpathById.get(folder.id)
  const rowTitle = isRootOffline
    ? rootStatus === 'timeout'
      ? t('sidebar.rootTimeoutTooltip', { path: folder.fullPath })
      : t('sidebar.rootMissingTooltip', { path: folder.fullPath })
    : isTrailTarget
      ? t('sidebar.trailTargetTitle', { path: folder.fullPath })
      : isTrailFocus && trailSubpath
        ? t('sidebar.trailFocusTitle', { subpath: trailSubpath })
        : folder.fullPath
  const displayCount =
    backendMode === 'tauri'
      ? (folder.subtreeMediaCount ?? folder.directMediaCount ?? 0)
      : countItemsInSubtree(folder.id, folders, directCounts)
  const unscanned =
    backendMode === 'tauri' ? (folder.unscannedSubtreeCount ?? 0) : 0
  const countLabel =
    displayCount > 0 && unscanned > 0
      ? `${displayCount}+`
      : displayCount > 0
        ? String(displayCount)
        : unscanned > 0
          ? '…'
          : ''
  const countTitle =
    displayCount > 0 && unscanned > 0
      ? t('sidebar.countPartialTitle', { count: displayCount, unscanned })
      : displayCount > 0
        ? t('sidebar.countIndexedTitle', { count: displayCount })
        : unscanned > 0
          ? t('sidebar.countUnscannedTitle', { unscanned })
          : undefined

  return (
    <div>
      <div
        data-folder-id={folder.id}
        title={rowTitle}
        className={cn(
          'group flex h-7 items-center gap-1 rounded-[6px] pr-1.5 text-[13px] transition-colors duration-120 cursor-pointer',
          isActive
            ? cn(
                'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium',
                isTrailTarget
                  ? 'ring-1 ring-inset ring-[var(--accent)]/75'
                  : isTrailFocus && 'ring-1 ring-inset ring-[var(--accent)]/45',
              )
            : isTrailTarget
              ? 'bg-[var(--accent-soft)]/70 text-[var(--text-primary)] font-medium ring-1 ring-inset ring-[var(--accent)]/75 hover:bg-[var(--accent-soft)]'
              : isTrailFocus
                ? 'bg-[var(--accent-soft)]/35 text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent)]/45 hover:bg-[var(--bg-surface-hover)]'
                : isTrailAncestor
                  ? 'text-[var(--text-primary)]/85 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        )}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        onClick={() => navigateToFolder(folder.id)}
        onContextMenu={(e) => {
          if (backendMode !== 'tauri') return
          e.preventDefault()
          e.stopPropagation()
          setCtxMenu({ x: e.clientX, y: e.clientY })
        }}
      >
        <button
          type="button"
          className={cn(
            'flex h-4 w-4 shrink-0 items-center justify-center rounded transition-colors',
            isTrailFocus && !isTrailTarget
              ? 'text-[var(--accent-text)] hover:text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
            !hasChildren && 'invisible',
          )}
          onClick={(e) => {
            e.stopPropagation()
            toggleFolderExpanded(folder.id)
          }}
          aria-label={isExpanded ? t('sidebar.collapseFolder') : t('sidebar.expandFolder')}
        >
          {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>

        {isRoot ? (
          isRootOffline ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warning-text)]" />
          ) : (
            <HardDrive
              className={cn(
                'h-3.5 w-3.5 shrink-0',
                isActive || isTrailFocus ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]',
              )}
            />
          )
        ) : isExpanded && hasChildren ? (
          <FolderOpen
            className={cn(
              'h-3.5 w-3.5 shrink-0',
              isActive || isTrailFocus ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]',
            )}
          />
        ) : (
          <Folder
            className={cn(
              'h-3.5 w-3.5 shrink-0',
              isActive || isTrailFocus ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]',
            )}
          />
        )}

        <span className={cn('min-w-0 flex-1 truncate', isRootOffline && 'opacity-75')}>
          {folder.name}
        </span>

        {isTrailTarget ? (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] shadow-[0_0_6px_var(--accent)] group-hover:hidden"
            aria-hidden="true"
          />
        ) : isTrailFocus ? (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]/80 group-hover:hidden"
            aria-hidden="true"
          />
        ) : null}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            refreshFolder(folder.id)
          }}
          className={cn(
            'flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] transition-opacity',
            isRefreshing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
          title={t('sidebar.refreshFolder')}
          aria-label={t('sidebar.refreshFolder')}
        >
          <RefreshCw className={cn('h-3 w-3', isRefreshing && 'animate-spin text-[var(--accent)]')} />
        </button>

        <span
          className="tabular-nums text-[11px] text-[var(--text-muted)] group-hover:hidden"
          title={countTitle}
        >
          {countLabel}
        </span>
      </div>

      {ctxMenu && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 min-w-[200px] rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-2xl backdrop-blur-md"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 216),
            top: Math.min(ctxMenu.y, window.innerHeight - (isRootOffline ? 240 : 210)),
          }}
        >
          {isRootOffline && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setCtxMenu(null)
                  void recheckLibraryRoots()
                }}
                className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--warning-text)] hover:bg-[var(--warning-soft)] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                {t('sidebar.recheckConnection')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={async () => {
                  setCtxMenu(null)
                  const picked = await pickDirectoryDialog(
                    t('settings.relocateRootDialogTitleNamed', { name: folder.name }),
                  )
                  if (picked) {
                    await relocateLibraryRoot(folder.rootId, picked)
                  }
                }}
                className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                {t('sidebar.relocateRootFolder')}
              </button>
              <div className="my-1 h-px bg-[var(--border-subtle)]" />
            </>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setCtxMenu(null)
              refreshFolder(folder.id)
            }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            {t('sidebar.refreshFolder')}
          </button>
          {isRoot && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCtxMenu(null)
                startIndexRoot(folder.rootId, 'deep')
              }}
              className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
              {t('sidebar.deepScanRoot')}
            </button>
          )}
          {!isRoot && (
            <button
              type="button"
              role="menuitem"
              onClick={async () => {
                setCtxMenu(null)
                const picked = await pickDirectoryDialog(
                  t('settings.relocateFolderDialogTitleNamed', { name: folder.name }),
                )
                if (picked) {
                  await relocateFolder(folder.id, picked)
                }
              }}
              className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              {t('sidebar.relocateSubfolder')}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              setCtxMenu(null)
              try {
                await navigator.clipboard.writeText(folder.fullPath)
                pushToast(t('toast.pathCopiedFolder'), 'success')
              } catch {
                pushToast(t('toast.pathFallback', { path: folder.fullPath }), 'info')
              }
            }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            {t('sidebar.copyPath')}
          </button>
          {!isOwningRootOffline && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCtxMenu(null)
                void openFolderInExplorer(folder.id)
              }}
              className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              {t('sidebar.openInExplorer')}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setCtxMenu(null)
              void startFaceScan('folder', folder.id)
            }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <ScanFace className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
            {t('sidebar.scanFolderFaces')}
          </button>
        </div>
      )}

      {hasChildren && isExpanded && (
        <div className="relative">
          {isTrailAncestor && (
            <span
              className="pointer-events-none absolute top-0 bottom-1 w-px bg-[var(--accent)]/35"
              style={{ left: `${15 + depth * 14}px` }}
              aria-hidden="true"
            />
          )}
          {folder.childrenIds.map((childId) => (
            <FolderTreeRow
              key={childId}
              folderId={childId}
              depth={depth + 1}
              directCounts={directCounts}
              trailInfo={trailInfo}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function LeftSidebar() {
  const t = useT()
  const backendMode = useBicasaStore((s) => s.backendMode)
  const folders = useBicasaStore((s) => s.folders)
  const libraryRoots = useBicasaStore((s) => s.libraryRoots)
  const globalTotalMedia = useBicasaStore((s) => s.globalTotalMedia)
  const globalFavoriteCount = useBicasaStore((s) => s.globalFavoriteCount)
  const scanProgress = useBicasaStore((s) => s.scanProgress)
  const gentleBgIndex = useBicasaStore((s) => s.gentleBgIndex)
  const gentleIndexStatus = useBicasaStore((s) => s.gentleIndexStatus)
  const isCancellingIndex = useBicasaStore((s) => s.isCancellingIndex)
  const isPausingGentleIndex = useBicasaStore((s) => s.isPausingGentleIndex)
  const setGentleBgIndex = useBicasaStore((s) => s.setGentleBgIndex)
  const startIndexRoot = useBicasaStore((s) => s.startIndexRoot)
  const cancelIndexRoot = useBicasaStore((s) => s.cancelIndexRoot)
  const open = useBicasaStore((s) => s.leftSidebarOpen)
  const width = useBicasaStore((s) => s.leftSidebarWidth)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const expandedFolders = useBicasaStore((s) => s.expandedFolders)
  const selectedPhotoFolderTrail = useBicasaStore((s) => s.selectedPhotoFolderTrail)
  const userSelectedInView = useBicasaStore((s) => s.userSelectedInView)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const treeRevealNonce = useBicasaStore((s) => s.treeRevealNonce)
  const navScrollRef = useRef<HTMLDivElement>(null)
  const lastRevealNonceRef = useRef(treeRevealNonce)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const persons = useBicasaStore((s) => s.persons)
  const hardwareMode = useBicasaStore((s) => s.hardwareMode)
  const aiStatus = useBicasaStore((s) => s.aiStatus)
  const aiModels = useBicasaStore((s) => s.aiModels)
  const faceScanProgress = useBicasaStore((s) => s.faceScanProgress)
  const pauseFaceScan = useBicasaStore((s) => s.pauseFaceScan)
  const resumeFaceScan = useBicasaStore((s) => s.resumeFaceScan)
  const cancelFaceScan = useBicasaStore((s) => s.cancelFaceScan)
  const themeId = useBicasaStore((s) => s.themeId)
  const setThemeId = useBicasaStore((s) => s.setThemeId)
  const aiScanPaused = useBicasaStore((s) => s.aiScanPaused)
  const aiScanProgress = useBicasaStore((s) => s.aiScanProgress)
  const navigateToAll = useBicasaStore((s) => s.navigateToAll)
  const navigateToFavorites = useBicasaStore((s) => s.navigateToFavorites)
  const navigateToPeople = useBicasaStore((s) => s.navigateToPeople)
  const navigateToMemories = useBicasaStore((s) => s.navigateToMemories)
  const navigateToAlbums = useBicasaStore((s) => s.navigateToAlbums)
  const albums = useBicasaStore((s) => s.albums)
  const memoriesEnabled = useBicasaStore((s) => s.memoriesEnabled)
  const memoriesOverview = useBicasaStore((s) => s.memoriesOverview)
  const openSettings = useBicasaStore((s) => s.openSettings)
  const toggleAiScanPaused = useBicasaStore((s) => s.toggleAiScanPaused)

  const directCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of mediaItems) {
      map.set(item.folderId, (map.get(item.folderId) ?? 0) + 1)
    }
    return map
  }, [mediaItems])

  const favoriteCount = useMemo(
    () =>
      backendMode === 'tauri'
        ? globalFavoriteCount
        : mediaItems.filter((m) => m.isFavorite).length,
    [backendMode, globalFavoriteCount, mediaItems],
  )
  const visiblePersonCount = useMemo(
    () => persons.filter((p) => !p.isHidden).length,
    [persons],
  )
  const rootFolderIds = useMemo(
    () => Object.values(folders).filter((f) => f.parentId === null).map((f) => f.id),
    [folders],
  )
  const totalIndexedMedia = useMemo(() => {
    if (backendMode === 'tauri') {
      return globalTotalMedia > 0 ? globalTotalMedia : mediaItems.length
    }
    return mediaItems.length
  }, [backendMode, globalTotalMedia, mediaItems.length])
  const activeRoot = useMemo(() => {
    if (activeView === 'folder' && activeFolderId && folders[activeFolderId]) {
      const hit = libraryRoots.find((r) => r.id === folders[activeFolderId].rootId)
      if (hit) return hit
    }
    return libraryRoots[0] ?? null
  }, [activeView, activeFolderId, folders, libraryRoots])

  const trailInfo = useMemo<TrailHighlightInfo>(() => {
    const empty: TrailHighlightInfo = {
      trailIdSet: new Set(),
      targetId: null,
      deepestVisibleId: null,
      relativeSubpathById: new Map(),
    }
    if ((!userSelectedInView && lightboxMediaId === null) || selectedPhotoFolderTrail.length === 0) {
      return empty
    }
    const targetId = selectedPhotoFolderTrail[selectedPhotoFolderTrail.length - 1].id
    // Already viewing the exact folder where the selected photo lives — skip redundant trail styling
    if (activeView === 'folder' && activeFolderId === targetId) {
      return empty
    }

    const trailIdSet = new Set(selectedPhotoFolderTrail.map((step) => step.id))
    const relativeSubpathById = new Map<string, string>()
    for (let i = 0; i < selectedPhotoFolderTrail.length; i++) {
      relativeSubpathById.set(
        selectedPhotoFolderTrail[i].id,
        selectedPhotoFolderTrail
          .slice(i)
          .map((s) => s.name)
          .join(' › '),
      )
    }

    let deepestVisibleId: string | null = null
    for (let i = 0; i < selectedPhotoFolderTrail.length; i++) {
      const step = selectedPhotoFolderTrail[i]
      if (i === 0) {
        if (!folders[step.id]) break
        deepestVisibleId = step.id
      } else {
        const prev = selectedPhotoFolderTrail[i - 1]
        if (
          !expandedFolders.includes(prev.id) ||
          !folders[prev.id]?.childrenIds.includes(step.id) ||
          !folders[step.id]
        ) {
          break
        }
        deepestVisibleId = step.id
      }
    }

    return { trailIdSet, targetId, deepestVisibleId, relativeSubpathById }
  }, [
    activeView,
    activeFolderId,
    expandedFolders,
    folders,
    lightboxMediaId,
    selectedPhotoFolderTrail,
    userSelectedInView,
  ])

  const deepestVisibleId = trailInfo.deepestVisibleId
  useEffect(() => {
    const isExplicitReveal = treeRevealNonce !== lastRevealNonceRef.current
    lastRevealNonceRef.current = treeRevealNonce

    if (!open || !deepestVisibleId) return

    const scrollToTarget = () => {
      const container = navScrollRef.current
      if (!container) return
      const el = container.querySelector<HTMLElement>(
        `[data-folder-id="${deepestVisibleId.replace(/"/g, '\\"')}"]`,
      )
      if (!el) return
      el.scrollIntoView({
        block: isExplicitReveal ? 'center' : 'nearest',
        behavior: 'smooth',
      })
    }

    const rafId = window.requestAnimationFrame(scrollToTarget)
    const timerId = isExplicitReveal ? window.setTimeout(scrollToTarget, 210) : undefined
    return () => {
      window.cancelAnimationFrame(rafId)
      if (timerId !== undefined) window.clearTimeout(timerId)
    }
  }, [deepestVisibleId, open, treeRevealNonce])

  const activeModel = useMemo(() => aiModels.find((m) => m.active) ?? null, [aiModels])
  const effectiveProvider = backendMode === 'tauri' ? (aiStatus?.activeProvider ?? 'unavailable') : hardwareMode
  const showDmlDot = activeModel !== null && effectiveProvider === 'directml'
  const showCpuDot = activeModel !== null && effectiveProvider === 'cpu'
  const aiBadgeLabel = backendMode !== 'tauri'
    ? hardwareMode === 'directml' ? 'DML' : 'CPU'
    : !activeModel || effectiveProvider === 'unavailable'
      ? 'AI'
      : effectiveProvider === 'directml'
        ? 'DML'
        : 'CPU'
  const aiBadgeTitle = backendMode !== 'tauri'
    ? hardwareMode === 'directml'
      ? t('sidebar.aiBadgeMockDml')
      : t('sidebar.aiBadgeMockCpu')
    : !activeModel
      ? t('sidebar.aiBadgeNoModel')
      : effectiveProvider === 'directml'
        ? aiStatus?.deviceName
          ? t('sidebar.aiBadgeDmlDevice', { device: aiStatus.deviceName })
          : t('sidebar.aiBadgeDml')
        : effectiveProvider === 'cpu'
          ? aiStatus?.fallbackReason
            ? t('sidebar.aiBadgeCpuReason', { reason: aiStatus.fallbackReason })
            : t('sidebar.aiBadgeCpu')
          : t('sidebar.aiBadgeUnavailable')

  return (
    <aside
      className={cn(
        'chrome-select-none flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] overflow-hidden sidebar-transition',
        !open && 'border-r-0 opacity-0 pointer-events-none',
      )}
      style={{ width: open ? width : 0 }}
      aria-hidden={!open}
    >
      <div className="flex h-full flex-col" style={{ width }}>
        {/* Minimal sidebar header (brand logo lives in native titlebar; keep h-12 horizontal baseline) */}
        <div className="flex h-12 shrink-0 items-center px-3.5 border-b border-[var(--border-subtle)]">
          <span className="text-[13px] font-medium text-[var(--text-primary)]">
            {t('sidebar.sectionLibrary')}
          </span>
        </div>

        {/* Scrollable nav content */}
        <div ref={navScrollRef} className="flex-1 overflow-y-auto px-2 py-2.5 space-y-5">
          {/* Library Shortcuts */}
          <section>
            <nav className="space-y-0.5">
              <button
                type="button"
                onClick={navigateToAll}
                className={cn(
                  'flex h-8 w-full items-center gap-2.5 rounded-[6px] px-2 text-[13px] transition-colors cursor-pointer',
                  activeView === 'all'
                    ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <Images
                  className={cn(
                    'h-4 w-4 shrink-0',
                    activeView === 'all' ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]',
                  )}
                />
                <span className="flex-1 truncate text-left">{t('sidebar.allMedia')}</span>
                <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {totalIndexedMedia}
                </span>
              </button>

              <button
                type="button"
                onClick={navigateToFavorites}
                className={cn(
                  'flex h-8 w-full items-center gap-2.5 rounded-[6px] px-2 text-[13px] transition-colors cursor-pointer',
                  activeView === 'favorites'
                    ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <Heart
                  className={cn(
                    'h-4 w-4 shrink-0',
                    activeView === 'favorites' ? 'text-[var(--danger)]' : 'text-[var(--text-muted)]',
                  )}
                />
                <span className="flex-1 truncate text-left">{t('sidebar.favorites')}</span>
                <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {favoriteCount}
                </span>
              </button>

              <button
                type="button"
                onClick={navigateToPeople}
                className={cn(
                  'flex h-8 w-full items-center gap-2.5 rounded-[6px] px-2 text-[13px] transition-colors cursor-pointer',
                  activeView === 'people' || activeView === 'person-detail'
                    ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <Users
                  className={cn(
                    'h-4 w-4 shrink-0',
                    activeView === 'people' || activeView === 'person-detail'
                      ? 'text-[var(--accent)]'
                      : 'text-[var(--text-muted)]',
                  )}
                />
                <span className="flex-1 truncate text-left">{t('sidebar.people')}</span>
                <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {visiblePersonCount}
                </span>
              </button>

              {/* Phase 4A: Albums Group (shows Memories + My Albums when enabled & cards exist) */}
              {(() => {
                const memoryCardsCount = memoriesOverview?.cards.length ?? 0
                const showMemoriesChild = memoriesEnabled && memoryCardsCount > 0
                const hasUnseenMemories = Boolean(memoriesOverview?.hasUnseen && showMemoriesChild)
                const isMemoriesActive = activeView === 'memories' || activeView === 'memory-detail'
                const isAlbumsActive = activeView === 'albums' || activeView === 'album-detail'

                if (!showMemoriesChild) {
                  return (
                    <button
                      type="button"
                      onClick={navigateToAlbums}
                      className={cn(
                        'flex h-8 w-full items-center gap-2.5 rounded-[6px] px-2 text-[13px] transition-colors cursor-pointer',
                        isAlbumsActive
                          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      <FolderHeart
                        className={cn(
                          'h-4 w-4 shrink-0',
                          isAlbumsActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]',
                        )}
                      />
                      <span className="flex-1 truncate text-left">{t('sidebar.myAlbums')}</span>
                      <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                        {albums.length}
                      </span>
                    </button>
                  )
                }

                return (
                  <div className="pt-0.5 space-y-0.5">
                    <div className="flex h-7 items-center gap-2 px-2 text-[12px] font-medium text-[var(--text-secondary)]">
                      <FolderHeart className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      <span className="flex-1 truncate">{t('sidebar.albums')}</span>
                    </div>
                    <div className="space-y-0.5 pl-4">
                      <button
                        type="button"
                        onClick={navigateToMemories}
                        className={cn(
                          'flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors cursor-pointer',
                          isMemoriesActive
                            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        <Sparkles
                          className={cn(
                            'h-3.5 w-3.5 shrink-0',
                            isMemoriesActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]',
                          )}
                        />
                        <span className="flex-1 truncate text-left">{t('sidebar.memories')}</span>
                        {hasUnseenMemories && (
                          <span
                            data-testid="memories-unseen-dot"
                            className="memory-dot-pulse h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                            aria-hidden="true"
                          />
                        )}
                        <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                          {memoryCardsCount}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={navigateToAlbums}
                        className={cn(
                          'flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-[13px] transition-colors cursor-pointer',
                          isAlbumsActive
                            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        <Images
                          className={cn(
                            'h-3.5 w-3.5 shrink-0',
                            isAlbumsActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]',
                          )}
                        />
                        <span className="flex-1 truncate text-left">{t('sidebar.myAlbums')}</span>
                        <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                          {albums.length}
                        </span>
                      </button>
                    </div>
                  </div>
                )
              })()}
            </nav>
          </section>

          <div className="mx-2 h-px bg-[var(--border-subtle)]" />

          {/* Folder Tree */}
          <section>
            <div className="mb-1.5 flex items-center justify-between px-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                {t('sidebar.sectionFolders')}
              </span>
              <span className="text-[10px] text-[var(--text-muted)]">{t('sidebar.lazyExpand')}</span>
            </div>
            <div className="space-y-0.5">
              {rootFolderIds.length > 0 ? (
                rootFolderIds.map((rid) => (
                  <FolderTreeRow
                    key={rid}
                    folderId={rid}
                    depth={0}
                    directCounts={directCounts}
                    trailInfo={trailInfo}
                  />
                ))
              ) : (
                <button
                  type="button"
                  onClick={() => openSettings('general')}
                  className="flex h-8 w-full items-center justify-center rounded-[6px] border border-dashed border-[var(--border-strong)] px-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {t('sidebar.addRootPrompt')}
                </button>
              )}
            </div>
          </section>
        </div>

        {/* Bottom pinned status & settings */}
        <div className="shrink-0 border-t border-[var(--border-subtle)] p-2 space-y-1.5">
          {/* Background indexing status (real in Tauri mode, simulated in mock) */}
          {backendMode === 'tauri' ? (
            scanProgress ? (
              <div className="rounded-[6px] bg-[var(--bg-surface)]/70 px-2.5 py-2 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="truncate text-[var(--text-secondary)]">
                    {t('sidebar.scanning', {
                      scanned: scanProgress.scannedFolders,
                      total: scanProgress.totalKnownFolders,
                    })}
                  </span>
                  <button
                    type="button"
                    disabled={isCancellingIndex}
                    onClick={cancelIndexRoot}
                    className="inline-flex h-5 shrink-0 items-center gap-1 rounded-[5px] border border-[rgba(239,68,68,0.35)] bg-[var(--danger-soft)] px-1.5 text-[10px] font-medium text-[var(--danger-text)] hover:bg-[rgba(239,68,68,0.22)] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    {isCancellingIndex ? t('common.stopping') : t('common.stop')}
                  </button>
                </div>
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (scanProgress.scannedFolders /
                            Math.max(1, scanProgress.totalKnownFolders)) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                </div>
                <div className="truncate tabular-nums text-[10px] text-[var(--text-muted)]">
                  {t('sidebar.indexedCount', { count: scanProgress.indexedMedia })}
                </div>
              </div>
            ) : (gentleBgIndex || isPausingGentleIndex) && gentleIndexStatus?.active && gentleIndexStatus.remainingUnscanned > 0 ? (
              <div className="rounded-[6px] bg-[var(--bg-surface)]/70 px-2.5 py-1.5 space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate text-[var(--text-secondary)]">
                    {t('sidebar.gentleIndexRemaining', { count: gentleIndexStatus.remainingUnscanned })}
                  </span>
                  <button
                    type="button"
                    disabled={isPausingGentleIndex}
                    onClick={() => void setGentleBgIndex(false)}
                    className="inline-flex h-5 shrink-0 items-center gap-1 rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <Pause className="h-2.5 w-2.5" />
                    {isPausingGentleIndex ? t('common.pausing') : t('common.pause')}
                  </button>
                </div>
                {gentleIndexStatus.currentFolder && (
                  <div className="truncate text-[10px] text-[var(--text-muted)]" title={gentleIndexStatus.currentFolder}>
                    {gentleIndexStatus.currentFolder}
                  </div>
                )}
              </div>
            ) : activeRoot ? (
              <button
                type="button"
                onClick={() => startIndexRoot(activeRoot.id)}
                className="flex h-7 w-full items-center justify-center gap-1.5 rounded-[6px] bg-[var(--bg-surface)]/70 px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                title={t('sidebar.scanRootAllTitle', { path: activeRoot.path })}
              >
                <RefreshCw className="h-3 w-3 shrink-0" />
                <span className="truncate">{t('sidebar.scanRootAllButton', { label: activeRoot.label })}</span>
              </button>
            ) : null
          ) : (
            <div className="rounded-[6px] bg-[var(--bg-surface)]/70 px-2.5 py-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="truncate text-[var(--text-secondary)]">
                  {aiScanPaused ? t('sidebar.mockFacePaused') : t('sidebar.mockFaceScanning')}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="tabular-nums text-[var(--text-muted)]">{aiScanProgress}%</span>
                  <button
                    type="button"
                    onClick={toggleAiScanPaused}
                    className="flex h-4 w-4 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer"
                    title={aiScanPaused ? t('sidebar.mockResumeScan') : t('sidebar.mockPauseScan')}
                    aria-label={aiScanPaused ? t('sidebar.mockResumeScan') : t('sidebar.mockPauseScan')}
                  >
                    {aiScanPaused ? <Play className="h-2.5 w-2.5" /> : <Pause className="h-2.5 w-2.5" />}
                  </button>
                </div>
              </div>
              <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-300',
                    aiScanPaused ? 'bg-[var(--text-muted)]' : 'bg-[var(--accent)]',
                  )}
                  style={{ width: `${aiScanProgress}%` }}
                />
              </div>
            </div>
          )}

          {/* Real Phase 3A Face Scan Progress Widget */}
          {backendMode === 'tauri' && faceScanProgress && (() => {
            const isResuming = faceScanProgress.isResuming && faceScanProgress.overallTotal > 0
            const displayDone = isResuming
              ? Math.min(
                  faceScanProgress.overallTotal,
                  faceScanProgress.alreadyScanned + faceScanProgress.processed,
                )
              : faceScanProgress.processed
            const displayTotal = isResuming
              ? faceScanProgress.overallTotal
              : faceScanProgress.total
            const percent =
              displayTotal > 0
                ? Math.min(100, Math.round((displayDone / displayTotal) * 100))
                : 8
            return (
              <div className="rounded-[6px] bg-[var(--bg-surface)]/70 px-2.5 py-2 space-y-1.5">
                <div className="flex items-center justify-between gap-1 text-[11px]">
                  <span className="truncate text-[var(--text-secondary)]">
                    {faceScanProgress.paused
                      ? t('sidebar.faceScanPaused')
                      : faceScanProgress.yielding
                        ? t('sidebar.faceScanYielding')
                        : isResuming
                          ? t('sidebar.faceScanProgressResuming', {
                              done: displayDone,
                              total: displayTotal,
                            })
                          : t('sidebar.faceScanProgress', {
                              processed: faceScanProgress.processed,
                              total: faceScanProgress.total,
                            })}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        void (faceScanProgress.paused ? resumeFaceScan() : pauseFaceScan())
                      }
                      className="flex h-5 w-5 items-center justify-center rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                      title={faceScanProgress.paused ? t('sidebar.resumeScan') : t('sidebar.pauseScan')}
                      aria-label={faceScanProgress.paused ? t('sidebar.resumeScan') : t('sidebar.pauseScan')}
                    >
                      {faceScanProgress.paused ? (
                        <Play className="h-2.5 w-2.5 fill-current" />
                      ) : (
                        <Pause className="h-2.5 w-2.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void cancelFaceScan()}
                      className="flex h-5 w-5 items-center justify-center rounded border border-[rgba(239,68,68,0.35)] bg-[var(--danger-soft)] text-[var(--danger-text)] hover:bg-[rgba(239,68,68,0.22)] cursor-pointer"
                      title={t('sidebar.stopScan')}
                      aria-label={t('sidebar.stopScan')}
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                    </button>
                  </div>
                </div>
                <div className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all duration-200',
                      faceScanProgress.paused || faceScanProgress.yielding
                        ? 'bg-[var(--text-muted)]'
                        : 'bg-[var(--accent)]',
                    )}
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="truncate tabular-nums text-[10px] text-[var(--text-muted)]">
                  {t('sidebar.faceScanFacesFound', { count: faceScanProgress.facesFound })}
                  {faceScanProgress.currentFilename ? ` · ${faceScanProgress.currentFilename}` : ''}
                </div>
              </div>
            )
          })()}

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => openSettings('general')}
              className="flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-[6px] px-2 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Settings className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <span className="flex-1 truncate text-left">{t('sidebar.settings')}</span>
              <span
                className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]"
                title={aiBadgeTitle}
                onClick={(e) => {
                  e.stopPropagation()
                  openSettings('ai')
                }}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    backendMode !== 'tauri'
                      ? hardwareMode === 'directml'
                        ? 'bg-emerald-500'
                        : 'bg-amber-500'
                      : showDmlDot
                        ? 'bg-emerald-500'
                        : showCpuDot
                          ? 'bg-amber-500'
                          : 'bg-[var(--text-muted)]/60',
                  )}
                />
                {aiBadgeLabel}
              </span>
            </button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  title={t('sidebar.quickSwitchTheme')}
                  aria-label={t('sidebar.quickSwitchTheme')}
                >
                  <Palette className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end" className="min-w-[180px]">
                {BICASA_THEMES.map((theme) => (
                  <DropdownMenuCheckboxItem
                    key={theme.id}
                    checked={themeId === theme.id}
                    onCheckedChange={() => setThemeId(theme.id)}
                    className="gap-2"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-3 w-3 shrink-0 rounded-full ring-1 ring-[var(--border-strong)]"
                        style={{ backgroundColor: theme.swatches.canvas, boxShadow: `inset 0 0 0 2px ${theme.swatches.accent}66` }}
                      />
                      <span>{getLocalizedThemeName(theme.id, t)}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </aside>
  )
}
