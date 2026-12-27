import {
  ArrowLeft,
  ArrowUpDown,
  ChevronRight,
  FileText,
  FolderOutput,
  Heart,
  Info,
  Loader2,
  PanelLeft,
  ScanFace,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { SortOption } from '@/types/bicasa'

interface TopToolbarProps {
  zoomPercent: number
  onResetZoom: () => void
  visibleIds: string[]
}

const SORT_LABELS: Record<SortOption, string> = {
  'date-desc': '拍攝日期（新到舊）',
  'date-asc': '拍攝日期（舊到新）',
  'name-asc': '檔名（A–Z）',
  'size-desc': '檔案大小（大到小）',
}

export function TopToolbar({ zoomPercent, onResetZoom, visibleIds }: TopToolbarProps) {
  const leftSidebarOpen = useBicasaStore((s) => s.leftSidebarOpen)
  const rightInspectorOpen = useBicasaStore((s) => s.rightInspectorOpen)
  const toggleLeftSidebar = useBicasaStore((s) => s.toggleLeftSidebar)
  const toggleRightInspector = useBicasaStore((s) => s.toggleRightInspector)

  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const activePersonId = useBicasaStore((s) => s.activePersonId)
  const personFilterIds = useBicasaStore((s) => s.personFilterIds)
  const personFilterMode = useBicasaStore((s) => s.personFilterMode)
  const folders = useBicasaStore((s) => s.folders)
  const persons = useBicasaStore((s) => s.persons)

  const gridColumns = useBicasaStore((s) => s.gridColumns)
  const setGridColumns = useBicasaStore((s) => s.setGridColumns)
  const showFilenames = useBicasaStore((s) => s.showFilenames)
  const toggleShowFilenames = useBicasaStore((s) => s.toggleShowFilenames)
  const sortBy = useBicasaStore((s) => s.sortBy)
  const setSortBy = useBicasaStore((s) => s.setSortBy)

  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const isCropMode = useBicasaStore((s) => s.isCropMode)
  const showFaceOverlay = useBicasaStore((s) => s.showFaceOverlay)
  const isScanningSingleFace = useBicasaStore((s) => s.isScanningSingleFace)
  const mediaItems = useBicasaStore((s) => s.mediaItems)

  const navigateToAll = useBicasaStore((s) => s.navigateToAll)
  const navigateToFolder = useBicasaStore((s) => s.navigateToFolder)
  const navigateToPeople = useBicasaStore((s) => s.navigateToPeople)
  const closeLightbox = useBicasaStore((s) => s.closeLightbox)
  const exitCropMode = useBicasaStore((s) => s.exitCropMode)
  const toggleFaceOverlay = useBicasaStore((s) => s.toggleFaceOverlay)
  const toggleFavorite = useBicasaStore((s) => s.toggleFavorite)
  const enterCropMode = useBicasaStore((s) => s.enterCropMode)
  const openBatchExport = useBicasaStore((s) => s.openBatchExport)
  const setSearchOpen = useBicasaStore((s) => s.setSearchOpen)

  const lightboxItem = lightboxMediaId
    ? mediaItems.find((m) => m.id === lightboxMediaId) ?? null
    : null

  // Build folder breadcrumb chain
  const folderChain = []
  if (activeView === 'folder') {
    let cursor: string | null = activeFolderId
    while (cursor && folders[cursor]) {
      folderChain.unshift(folders[cursor])
      cursor = folders[cursor].parentId
    }
  }

  const activePerson = activePersonId
    ? persons.find((p) => p.id === activePersonId) ?? null
    : null

  const filterPersons = personFilterIds
    .map((id) => persons.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
  const filterTitle = filterPersons
    .map((p) => p.name)
    .join(personFilterMode === 'and' ? ' ∩ ' : ' ∪ ')
  const filterSuffix = personFilterMode === 'and' ? '（合照）' : '（任一人）'

  const canBatchExport =
    !lightboxItem &&
    visibleIds.length > 0 &&
    (activeView === 'person-detail' ||
      activeView === 'people-filter' ||
      activeView === 'favorites')

  const exportScopeTitle =
    activeView === 'favorites'
      ? '收藏'
      : activeView === 'person-detail'
        ? activePerson?.name ?? '人物相簿'
        : `${filterTitle}${filterSuffix}`

  return (
    <header className="chrome-select-none z-20 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-toolbar)] px-3 backdrop-blur-md">
      {/* Left: Sidebar toggle + Breadcrumbs */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={toggleLeftSidebar}
              className={cn(leftSidebarOpen && 'text-[var(--text-primary)]')}
              aria-label="切換左側邊欄"
            >
              <PanelLeft className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>左側邊欄（[）</TooltipContent>
        </Tooltip>

        {lightboxItem ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                onClick={isCropMode ? exitCropMode : closeLightbox}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{isCropMode ? '取消編輯' : '返回'}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{isCropMode ? '退出編輯（Esc）' : '返回網格（Esc）'}</TooltipContent>
          </Tooltip>
        ) : (activeView === 'person-detail' || activeView === 'people-filter') ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                onClick={navigateToPeople}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>返回人物牆（Esc）</TooltipContent>
          </Tooltip>
        ) : null}

        <nav className="flex min-w-0 items-center gap-1 text-[13px] font-medium">
          {lightboxItem ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[var(--text-primary)]">{lightboxItem.filename}</span>
              {isCropMode && (
                <span className="shrink-0 rounded-[4px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]">
                  編輯模式
                </span>
              )}
            </div>
          ) : activeView === 'all' ? (
            <span className="truncate text-[var(--text-primary)]">全部媒體</span>
          ) : activeView === 'favorites' ? (
            <span className="truncate text-[var(--text-primary)]">收藏</span>
          ) : activeView === 'people' ? (
            <span className="truncate text-[var(--text-primary)]">人物 (AI)</span>
          ) : activeView === 'person-detail' ? (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={navigateToPeople}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                人物
              </button>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate text-[var(--text-primary)]">{activePerson?.name ?? '未知人物'}</span>
            </div>
          ) : activeView === 'people-filter' ? (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={navigateToPeople}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                人物
              </button>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate text-[var(--text-primary)]">
                {filterTitle || '多選篩選'}
                {filterTitle && (
                  <span className="ml-1 text-[11px] font-normal text-[var(--text-secondary)]">
                    {filterSuffix}
                  </span>
                )}
              </span>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-0.5">
              {folderChain.map((node, i) => (
                <div key={node.id} className="flex min-w-0 items-center gap-0.5">
                  {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />}
                  <button
                    type="button"
                    onClick={() => navigateToFolder(node.id)}
                    className={cn(
                      'truncate rounded-[4px] px-1 py-0.5 transition-colors cursor-pointer',
                      i === folderChain.length - 1
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {node.name}
                  </button>
                </div>
              ))}
              {folderChain.length === 0 && (
                <button type="button" onClick={navigateToAll} className="text-[var(--text-primary)] cursor-pointer">
                  圖庫
                </button>
              )}
            </div>
          )}
        </nav>
      </div>

      {/* Center: Restrained Search trigger */}
      {!isCropMode && (
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="hidden h-8 w-[260px] shrink-0 items-center gap-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 text-[12px] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-secondary)] md:flex cursor-pointer"
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 truncate text-left">搜尋照片、日期、相機…</span>
          <kbd className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 font-sans text-[10px] text-[var(--text-muted)]">
            Ctrl+K
          </kbd>
        </button>
      )}

      {/* Right: Context-sensitive minimal controls */}
      <div className="flex flex-1 items-center justify-end gap-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setSearchOpen(true)}
          className="md:hidden"
          aria-label="搜尋"
        >
          <Search className="h-4 w-4" />
        </Button>

        {isCropMode ? (
          <span className="text-[12px] text-[var(--text-secondary)]">
            非破壞性編輯 · 原檔不受影響
          </span>
        ) : lightboxItem ? (
          <>
            {lightboxItem.mediaType === 'image' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={toggleFaceOverlay}
                    disabled={isScanningSingleFace}
                    className={cn(showFaceOverlay && 'bg-[var(--accent-soft)] text-[var(--accent-text)]')}
                    aria-label="顯示或隱藏人臉框"
                  >
                    {isScanningSingleFace ? (
                      <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                    ) : (
                      <ScanFace className="h-4 w-4" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {isScanningSingleFace ? '正在偵測此照片人臉…' : '人臉框（O）'}
                </TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => toggleFavorite(lightboxItem.id)}
                  className={cn(lightboxItem.isFavorite && 'text-[var(--danger-text)] hover:text-[var(--danger-text)]')}
                  aria-label="切換收藏"
                >
                  <Heart className={cn('h-4 w-4', lightboxItem.isFavorite && 'fill-current')} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{lightboxItem.isFavorite ? '取消收藏（F）' : '加入收藏（F）'}</TooltipContent>
            </Tooltip>

            {lightboxItem.mediaType === 'image' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={enterCropMode}
                    className="gap-1.5"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>編輯</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>編輯照片（C）</TooltipContent>
              </Tooltip>
            )}

            {lightboxItem.mediaType === 'image' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={onResetZoom}
                    className="tabular-nums h-7 min-w-[48px] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    {zoomPercent}%
                  </button>
                </TooltipTrigger>
                <TooltipContent>重置適應視窗（0 / 1）</TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={toggleRightInspector}
                  className={cn(rightInspectorOpen && 'bg-[var(--accent-soft)] text-[var(--accent-text)]')}
                  aria-label="切換資訊面板"
                >
                  <Info className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Metadata 資訊（i）</TooltipContent>
            </Tooltip>
          </>
        ) : (
          <>
            {canBatchExport && (
              <Button
                variant="default"
                size="sm"
                onClick={() => openBatchExport(exportScopeTitle, visibleIds)}
                className="gap-1.5"
              >
                <FolderOutput className="h-3.5 w-3.5" />
                <span>匯出結果…</span>
              </Button>
            )}

            {activeView !== 'people' && (
              <>
                {/* Thumbnail size slider: left = small (10 cols), right = large (3 cols) */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="hidden items-center gap-2 px-2 sm:flex">
                      <span className="text-[10px] text-[var(--text-muted)]">小</span>
                      <Slider
                        className="w-20"
                        min={3}
                        max={10}
                        step={1}
                        value={[13 - gridColumns]}
                        onValueChange={([v]) => setGridColumns(13 - v)}
                        aria-label="縮圖大小"
                      />
                      <span className="text-[10px] text-[var(--text-muted)]">大</span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>縮圖大小（每列 {gridColumns} 張）</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={toggleShowFilenames}
                      className={cn(showFilenames && 'bg-[var(--accent-soft)] text-[var(--accent-text)]')}
                      aria-label="切換顯示檔名"
                    >
                      <FileText className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{showFilenames ? '隱藏檔名' : '顯示檔名'}</TooltipContent>
                </Tooltip>

                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label="排序方式">
                          <ArrowUpDown className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent>排序：{SORT_LABELS[sortBy]}</TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent align="end">
                    {(Object.keys(SORT_LABELS) as SortOption[]).map((key) => (
                      <DropdownMenuCheckboxItem
                        key={key}
                        checked={sortBy === key}
                        onCheckedChange={() => setSortBy(key)}
                      >
                        {SORT_LABELS[key]}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={toggleRightInspector}
                  className={cn(rightInspectorOpen && 'bg-[var(--accent-soft)] text-[var(--accent-text)]')}
                  aria-label="切換 Metadata 資訊面板"
                >
                  <Info className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Metadata 資訊（i）</TooltipContent>
            </Tooltip>
          </>
        )}
      </div>
    </header>
  )
}
