import { useMemo } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Heart,
  Images,
  Palette,
  Pause,
  Play,
  RefreshCw,
  Settings,
  Users,
  HardDrive,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { BICASA_THEMES } from '@/lib/themes'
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

interface TreeRowProps {
  folderId: string
  depth: number
  directCounts: Map<string, number>
}

function FolderTreeRow({ folderId, depth, directCounts }: TreeRowProps) {
  const backendMode = useBicasaStore((s) => s.backendMode)
  const folder = useBicasaStore((s) => s.folders[folderId])
  const folders = useBicasaStore((s) => s.folders)
  const expandedFolders = useBicasaStore((s) => s.expandedFolders)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const refreshingFolderId = useBicasaStore((s) => s.refreshingFolderId)
  const toggleFolderExpanded = useBicasaStore((s) => s.toggleFolderExpanded)
  const navigateToFolder = useBicasaStore((s) => s.navigateToFolder)
  const refreshFolder = useBicasaStore((s) => s.refreshFolder)

  if (!folder) return null

  const hasChildren =
    folder.childrenIds.length > 0 || Boolean(folder.hasSubfolders)
  const isExpanded = expandedFolders.includes(folder.id)
  const isActive = activeView === 'folder' && activeFolderId === folder.id
  const isRefreshing = refreshingFolderId === folder.id
  const isRoot = folder.parentId === null
  const displayCount =
    backendMode === 'tauri'
      ? (folder.subtreeMediaCount ?? folder.directMediaCount ?? 0)
      : countItemsInSubtree(folder.id, folders, directCounts)

  return (
    <div>
      <div
        className={cn(
          'group flex h-7 items-center gap-1 rounded-[6px] pr-1.5 text-[13px] transition-colors duration-120 cursor-pointer',
          isActive
            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        )}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        onClick={() => navigateToFolder(folder.id)}
      >
        <button
          type="button"
          className={cn(
            'flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]',
            !hasChildren && 'invisible',
          )}
          onClick={(e) => {
            e.stopPropagation()
            toggleFolderExpanded(folder.id)
          }}
          aria-label={isExpanded ? '收合資料夾' : '展開資料夾'}
        >
          {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>

        {isRoot ? (
          <HardDrive className={cn('h-3.5 w-3.5 shrink-0', isActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]')} />
        ) : isExpanded && hasChildren ? (
          <FolderOpen className={cn('h-3.5 w-3.5 shrink-0', isActive ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]')} />
        ) : (
          <Folder className={cn('h-3.5 w-3.5 shrink-0', isActive ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]')} />
        )}

        <span className="min-w-0 flex-1 truncate">{folder.name}</span>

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
          title="重新整理此資料夾"
          aria-label="重新整理此資料夾"
        >
          <RefreshCw className={cn('h-3 w-3', isRefreshing && 'animate-spin text-[var(--accent)]')} />
        </button>

        <span
          className="tabular-nums text-[11px] text-[var(--text-muted)] group-hover:hidden"
          title={displayCount > 0 ? `已索引 ${displayCount} 個媒體檔案（含子資料夾）` : undefined}
        >
          {displayCount > 0 ? displayCount : ''}
        </span>
      </div>

      {hasChildren && isExpanded && (
        <div>
          {folder.childrenIds.map((childId) => (
            <FolderTreeRow
              key={childId}
              folderId={childId}
              depth={depth + 1}
              directCounts={directCounts}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function LeftSidebar() {
  const backendMode = useBicasaStore((s) => s.backendMode)
  const folders = useBicasaStore((s) => s.folders)
  const libraryRoots = useBicasaStore((s) => s.libraryRoots)
  const globalTotalMedia = useBicasaStore((s) => s.globalTotalMedia)
  const globalFavoriteCount = useBicasaStore((s) => s.globalFavoriteCount)
  const scanProgress = useBicasaStore((s) => s.scanProgress)
  const startIndexRoot = useBicasaStore((s) => s.startIndexRoot)
  const cancelIndexRoot = useBicasaStore((s) => s.cancelIndexRoot)
  const open = useBicasaStore((s) => s.leftSidebarOpen)
  const width = useBicasaStore((s) => s.leftSidebarWidth)
  const activeView = useBicasaStore((s) => s.activeView)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const persons = useBicasaStore((s) => s.persons)
  const hardwareMode = useBicasaStore((s) => s.hardwareMode)
  const themeId = useBicasaStore((s) => s.themeId)
  const setThemeId = useBicasaStore((s) => s.setThemeId)
  const aiScanPaused = useBicasaStore((s) => s.aiScanPaused)
  const aiScanProgress = useBicasaStore((s) => s.aiScanProgress)
  const navigateToAll = useBicasaStore((s) => s.navigateToAll)
  const navigateToFavorites = useBicasaStore((s) => s.navigateToFavorites)
  const navigateToPeople = useBicasaStore((s) => s.navigateToPeople)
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
        {/* App brand header */}
        <div className="flex h-12 shrink-0 items-center justify-between px-3.5 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--bg-surface)] ring-1 ring-[var(--border-subtle)]">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)] shadow-[0_0_10px_rgba(59,130,246,0.55)]" />
            </div>
            <span className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
              Bicasa
            </span>
          </div>
          <span className="rounded-[4px] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
            {backendMode === 'tauri' ? 'v2.0' : '原型 v2'}
          </span>
        </div>

        {/* Scrollable nav content */}
        <div className="flex-1 overflow-y-auto px-2 py-3 space-y-5">
          {/* Library Shortcuts */}
          <section>
            <div className="mb-1.5 px-2 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              圖庫
            </div>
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
                <span className="flex-1 text-left">全部媒體</span>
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
                    activeView === 'favorites' ? 'text-rose-400' : 'text-[var(--text-muted)]',
                  )}
                />
                <span className="flex-1 text-left">收藏</span>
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
                <span className="flex-1 text-left">人物 (AI)</span>
                <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                  {visiblePersonCount}
                </span>
              </button>
            </nav>
          </section>

          <div className="mx-2 h-px bg-[var(--border-subtle)]" />

          {/* Folder Tree */}
          <section>
            <div className="mb-1.5 flex items-center justify-between px-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                資料夾
              </span>
              <span className="text-[10px] text-[var(--text-muted)]">懶展開</span>
            </div>
            <div className="space-y-0.5">
              {rootFolderIds.length > 0 ? (
                rootFolderIds.map((rid) => (
                  <FolderTreeRow
                    key={rid}
                    folderId={rid}
                    depth={0}
                    directCounts={directCounts}
                  />
                ))
              ) : (
                <button
                  type="button"
                  onClick={() => openSettings('general')}
                  className="flex h-8 w-full items-center justify-center rounded-[6px] border border-dashed border-[var(--border-strong)] px-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  尚未新增圖庫目錄…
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
                    掃描中 {scanProgress.scannedFolders}/{scanProgress.totalKnownFolders}
                  </span>
                  <button
                    type="button"
                    onClick={cancelIndexRoot}
                    className="shrink-0 text-[10px] text-[#f87171] hover:underline cursor-pointer"
                  >
                    停止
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
                  已索引 {scanProgress.indexedMedia} 筆
                </div>
              </div>
            ) : libraryRoots.length > 0 ? (
              <button
                type="button"
                onClick={() => startIndexRoot(libraryRoots[0].id)}
                className="flex h-7 w-full items-center justify-center gap-1.5 rounded-[6px] bg-[var(--bg-surface)]/70 px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                title="遞迴掃描圖庫所有子目錄（不阻塞瀏覽）"
              >
                <RefreshCw className="h-3 w-3" />
                <span>背景掃描全部子目錄</span>
              </button>
            ) : null
          ) : (
            <div className="rounded-[6px] bg-[var(--bg-surface)]/70 px-2.5 py-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-secondary)]">
                  {aiScanPaused ? '人臉佇列已暫停' : '模擬人臉掃描中'}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="tabular-nums text-[var(--text-muted)]">{aiScanProgress}%</span>
                  <button
                    type="button"
                    onClick={toggleAiScanPaused}
                    className="flex h-4 w-4 items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer"
                    title={aiScanPaused ? '繼續模擬掃描' : '暫停模擬掃描'}
                    aria-label={aiScanPaused ? '繼續模擬掃描' : '暫停模擬掃描'}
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

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => openSettings('general')}
              className="flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-[6px] px-2 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Settings className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <span className="flex-1 truncate text-left">設定</span>
              <span
                className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]"
                title={hardwareMode === 'directml' ? '目前 AI 後端：DirectML' : '目前 AI 後端：純 CPU'}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    hardwareMode === 'directml' ? 'bg-emerald-500' : 'bg-amber-500',
                  )}
                />
                {hardwareMode === 'directml' ? 'DML' : 'CPU'}
              </span>
            </button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  title="快速切換主題"
                  aria-label="快速切換主題"
                >
                  <Palette className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end" className="min-w-[180px]">
                {BICASA_THEMES.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={themeId === t.id}
                    onCheckedChange={() => setThemeId(t.id)}
                    className="gap-2"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-3 w-3 shrink-0 rounded-full ring-1 ring-[var(--border-strong)]"
                        style={{ backgroundColor: t.swatches.canvas, boxShadow: `inset 0 0 0 2px ${t.swatches.accent}66` }}
                      />
                      <span>{t.name}</span>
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
