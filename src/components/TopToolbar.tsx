import {
  ArrowLeft,
  ArrowUpDown,
  ChevronRight,
  FileText,
  FolderOutput,
  FolderPlus,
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
import { useT } from '@/i18n'
import { localizeMemoryTitle, localizePersonName } from '@/i18n/localizeBackend'
import { cn } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { SortOption } from '@/types/bicasa'

interface TopToolbarProps {
  zoomPercent: number
  onResetZoom: () => void
  visibleIds: string[]
}

export function TopToolbar({ zoomPercent, onResetZoom, visibleIds }: TopToolbarProps) {
  const t = useT()
  const sortLabels: Record<SortOption, string> = {
    'date-desc': t('toolbar.sortDateDesc'),
    'date-asc': t('toolbar.sortDateAsc'),
    'name-asc': t('toolbar.sortNameAsc'),
    'size-desc': t('toolbar.sortSizeDesc'),
  }
  const leftSidebarOpen = useBicasaStore((s) => s.leftSidebarOpen)
  const rightInspectorOpen = useBicasaStore((s) => s.rightInspectorOpen)
  const toggleLeftSidebar = useBicasaStore((s) => s.toggleLeftSidebar)
  const toggleRightInspector = useBicasaStore((s) => s.toggleRightInspector)

  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const activePersonId = useBicasaStore((s) => s.activePersonId)
  const personFilterIds = useBicasaStore((s) => s.personFilterIds)
  const personFilterMode = useBicasaStore((s) => s.personFilterMode)
  const viewReturnStack = useBicasaStore((s) => s.viewReturnStack)
  const folders = useBicasaStore((s) => s.folders)
  const persons = useBicasaStore((s) => s.persons)

  const gridColumns = useBicasaStore((s) => s.gridColumns)
  const setGridColumns = useBicasaStore((s) => s.setGridColumns)
  const showFilenames = useBicasaStore((s) => s.showFilenames)
  const toggleShowFilenames = useBicasaStore((s) => s.toggleShowFilenames)
  const sortBy = useBicasaStore((s) => s.sortBy)
  const setSortBy = useBicasaStore((s) => s.setSortBy)
  const memorySortBy = useBicasaStore((s) => s.memorySortBy)
  const setMemorySortBy = useBicasaStore((s) => s.setMemorySortBy)

  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const isCropMode = useBicasaStore((s) => s.isCropMode)
  const showFaceOverlay = useBicasaStore((s) => s.showFaceOverlay)
  const isScanningSingleFace = useBicasaStore((s) => s.isScanningSingleFace)
  const mediaItems = useBicasaStore((s) => s.mediaItems)

  const navigateToAll = useBicasaStore((s) => s.navigateToAll)
  const navigateToFolder = useBicasaStore((s) => s.navigateToFolder)
  const navigateToPeople = useBicasaStore((s) => s.navigateToPeople)
  const navigateToMemories = useBicasaStore((s) => s.navigateToMemories)
  const navigateToAlbums = useBicasaStore((s) => s.navigateToAlbums)
  const navigateBackFromReturnStack = useBicasaStore((s) => s.navigateBackFromReturnStack)
  const albums = useBicasaStore((s) => s.albums)
  const activeAlbumId = useBicasaStore((s) => s.activeAlbumId)
  const memoriesOverview = useBicasaStore((s) => s.memoriesOverview)
  const activeMemoryCardId = useBicasaStore((s) => s.activeMemoryCardId)
  const openAddToAlbumDialog = useBicasaStore((s) => s.openAddToAlbumDialog)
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

  const activePersonName = activePerson
    ? localizePersonName(activePerson.name, activePerson.isUnnamed, t)
    : t('toolbar.unknownPerson')

  const filterPersons = personFilterIds
    .map((id) => persons.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
  const filterTitle = filterPersons
    .map((p) => localizePersonName(p.name, p.isUnnamed, t))
    .join(personFilterMode === 'and' ? ' ∩ ' : ' ∪ ')
  const filterSuffix =
    personFilterMode === 'and' ? t('toolbar.filterSuffixAnd') : t('toolbar.filterSuffixOr')

  const prevReturn = viewReturnStack[viewReturnStack.length - 1] ?? null
  const returnTargetLabel = (() => {
    if (!prevReturn) return t('toolbar.peopleShort')
    switch (prevReturn.view) {
      case 'all':
        return t('toolbar.allMedia')
      case 'favorites':
        return t('toolbar.favorites')
      case 'folder':
        return folders[prevReturn.folderId]?.name || prevReturn.label || t('toolbar.library')
      case 'album-detail':
        return (
          (prevReturn.albumId ? albums.find((a) => a.id === prevReturn.albumId)?.name : undefined) ||
          prevReturn.label ||
          t('toolbar.albums')
        )
      case 'memory-detail': {
        const card = prevReturn.memoryCardId
          ? memoriesOverview?.cards.find((c) => c.id === prevReturn.memoryCardId)
          : undefined
        return card ? localizeMemoryTitle(card, t) : prevReturn.label || t('toolbar.memories')
      }
      case 'person-detail': {
        const p = prevReturn.personId
          ? persons.find((x) => x.id === prevReturn.personId)
          : undefined
        return p
          ? localizePersonName(p.name, p.isUnnamed, t)
          : prevReturn.label || t('toolbar.peopleShort')
      }
      case 'people-filter':
        return prevReturn.label || t('toolbar.multiSelectFilter')
      case 'people':
      default:
        return t('toolbar.peopleShort')
    }
  })()
  const showBackReturnButton =
    !lightboxItem &&
    (viewReturnStack.length > 0 || activeView === 'person-detail' || activeView === 'people-filter')
  const backButtonTooltip = prevReturn
    ? t('toolbar.backToTargetTooltip', { name: returnTargetLabel })
    : t('toolbar.backToPeopleTooltip')

  const activeAlbum = activeAlbumId ? albums.find((a) => a.id === activeAlbumId) ?? null : null
  const activeMemoryCard = activeMemoryCardId
    ? memoriesOverview?.cards.find((c) => c.id === activeMemoryCardId) ?? null
    : null
  const activeMemoryTitle = activeMemoryCard
    ? localizeMemoryTitle(activeMemoryCard, t)
    : t('toolbar.memories')

  const canBatchExport =
    !lightboxItem &&
    visibleIds.length > 0 &&
    (activeView === 'person-detail' ||
      activeView === 'people-filter' ||
      activeView === 'favorites')

  const exportScopeTitle =
    activeView === 'favorites'
      ? t('toolbar.favorites')
      : activeView === 'person-detail'
        ? activePerson
          ? activePersonName
          : t('toolbar.exportScopePersonFallback')
        : `${filterTitle}${filterSuffix}`

  return (
    <header className="chrome-select-none z-20 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-toolbar)] px-3 backdrop-blur-md overflow-hidden">
      {/* Left: Sidebar toggle + Breadcrumbs */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={toggleLeftSidebar}
              className={cn('shrink-0', leftSidebarOpen && 'text-[var(--text-primary)]')}
              aria-label={t('toolbar.toggleLeftSidebar')}
            >
              <PanelLeft className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t('toolbar.leftSidebarTooltip')}</TooltipContent>
        </Tooltip>

        {lightboxItem ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                onClick={isCropMode ? exitCropMode : closeLightbox}
                className="shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                <span>{isCropMode ? t('toolbar.cancelEdit') : t('common.back')}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {isCropMode ? t('toolbar.exitEditTooltip') : t('toolbar.backToGridTooltip')}
            </TooltipContent>
          </Tooltip>
        ) : showBackReturnButton ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                onClick={navigateBackFromReturnStack}
                className="max-w-[168px] shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                <span className="max-w-[136px] truncate">
                  {prevReturn
                    ? t('toolbar.backToShort', { name: returnTargetLabel })
                    : t('common.back')}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{backButtonTooltip}</TooltipContent>
          </Tooltip>
        ) : null}

        <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-[13px] font-medium">
          {lightboxItem ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[var(--text-primary)]">{lightboxItem.filename}</span>
              {isCropMode && (
                <span className="shrink-0 whitespace-nowrap rounded-[4px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]">
                  {t('toolbar.editModeBadge')}
                </span>
              )}
            </div>
          ) : activeView === 'all' ? (
            <span className="truncate text-[var(--text-primary)]">{t('toolbar.allMedia')}</span>
          ) : activeView === 'favorites' ? (
            <span className="truncate text-[var(--text-primary)]">{t('toolbar.favorites')}</span>
          ) : activeView === 'people' ? (
            <span className="truncate text-[var(--text-primary)]">{t('toolbar.people')}</span>
          ) : activeView === 'memories' ? (
            <span className="truncate text-[var(--text-primary)]">{t('toolbar.memories')}</span>
          ) : activeView === 'memory-detail' ? (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={navigateToMemories}
                className="shrink-0 whitespace-nowrap text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {t('toolbar.memories')}
              </button>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate text-[var(--text-primary)]">{activeMemoryTitle}</span>
            </div>
          ) : activeView === 'albums' ? (
            <span className="truncate text-[var(--text-primary)]">{t('toolbar.albums')}</span>
          ) : activeView === 'album-detail' ? (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={navigateToAlbums}
                className="shrink-0 whitespace-nowrap text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {t('toolbar.albums')}
              </button>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate text-[var(--text-primary)]">
                {activeAlbum?.name ?? t('toolbar.albums')}
              </span>
            </div>
          ) : activeView === 'person-detail' ? (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={navigateToPeople}
                className="shrink-0 whitespace-nowrap text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {t('toolbar.peopleShort')}
              </button>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate text-[var(--text-primary)]">{activePersonName}</span>
            </div>
          ) : activeView === 'people-filter' ? (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={navigateToPeople}
                className="shrink-0 whitespace-nowrap text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {t('toolbar.peopleShort')}
              </button>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate text-[var(--text-primary)]">
                {filterTitle || t('toolbar.multiSelectFilter')}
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
                    onClick={() => navigateToFolder(node.id, { preserveReturnStack: viewReturnStack.length > 0 })}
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
                  {t('toolbar.library')}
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
          className="hidden h-8 w-[180px] min-w-[148px] shrink items-center gap-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 text-[12px] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-secondary)] md:flex lg:w-[210px] xl:w-[260px] cursor-pointer"
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 truncate text-left">{t('toolbar.searchPlaceholder')}</span>
          <kbd className="shrink-0 rounded bg-[var(--bg-chip)] px-1.5 py-0.5 font-sans text-[10px] text-[var(--text-muted)]">
            Ctrl+K
          </kbd>
        </button>
      )}

      {/* Right: Context-sensitive minimal controls */}
      <div className="flex shrink-0 items-center justify-end gap-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setSearchOpen(true)}
          className="md:hidden"
          aria-label={t('toolbar.searchAria')}
        >
          <Search className="h-4 w-4" />
        </Button>

        {isCropMode ? (
          <span className="truncate text-[12px] text-[var(--text-secondary)]">
            {t('toolbar.nonDestructiveHint')}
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
                    aria-label={t('toolbar.toggleFaceOverlay')}
                  >
                    {isScanningSingleFace ? (
                      <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                    ) : (
                      <ScanFace className="h-4 w-4" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {isScanningSingleFace ? t('toolbar.scanningSingleFace') : t('toolbar.faceOverlayTooltip')}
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
                  aria-label={t('toolbar.toggleFavorite')}
                >
                  <Heart className={cn('h-4 w-4', lightboxItem.isFavorite && 'fill-current')} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {lightboxItem.isFavorite ? t('toolbar.removeFavoriteTooltip') : t('toolbar.addFavoriteTooltip')}
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => openAddToAlbumDialog([lightboxItem.id])}
                  aria-label={t('toolbar.addToAlbum')}
                >
                  <FolderPlus className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('toolbar.addToAlbum')}</TooltipContent>
            </Tooltip>

            {lightboxItem.mediaType === 'image' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={enterCropMode}
                    className="gap-1.5 whitespace-nowrap"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>{t('common.edit')}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('toolbar.editPhotoTooltip')}</TooltipContent>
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
                <TooltipContent>{t('toolbar.resetZoomTooltip')}</TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={toggleRightInspector}
                  className={cn(rightInspectorOpen && 'bg-[var(--accent-soft)] text-[var(--accent-text)]')}
                  aria-label={t('toolbar.toggleInspector')}
                >
                  <Info className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('toolbar.inspectorTooltip')}</TooltipContent>
            </Tooltip>
          </>
        ) : (
          <>
            {canBatchExport && (
              <Button
                variant="default"
                size="sm"
                onClick={() => openBatchExport(exportScopeTitle, visibleIds)}
                className="gap-1.5 whitespace-nowrap"
              >
                <FolderOutput className="h-3.5 w-3.5" />
                <span>{t('toolbar.exportResults')}</span>
              </Button>
            )}

            {activeView !== 'people' && activeView !== 'memories' && activeView !== 'albums' && (
              <>
                {/* Thumbnail size slider: left = small (10 cols), right = large (3 cols) */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="hidden items-center gap-2 px-2 sm:flex">
                      <span className="text-[10px] text-[var(--text-muted)]">{t('common.small')}</span>
                      <Slider
                        className="w-20"
                        min={3}
                        max={10}
                        step={1}
                        value={[13 - gridColumns]}
                        onValueChange={([v]) => setGridColumns(13 - v)}
                        aria-label={t('toolbar.thumbnailSize')}
                      />
                      <span className="text-[10px] text-[var(--text-muted)]">{t('common.large')}</span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>{t('toolbar.thumbnailSizeTooltip', { cols: gridColumns })}</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={toggleShowFilenames}
                      className={cn(showFilenames && 'bg-[var(--accent-soft)] text-[var(--accent-text)]')}
                      aria-label={t('toolbar.toggleFilenames')}
                    >
                      <FileText className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {showFilenames ? t('toolbar.hideFilenames') : t('toolbar.showFilenames')}
                  </TooltipContent>
                </Tooltip>

                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={t('toolbar.sortAria')}>
                          <ArrowUpDown className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t('toolbar.sortTooltip', {
                        label:
                          activeView === 'memory-detail'
                            ? memorySortBy === 'curated'
                              ? t('toolbar.sortCurated')
                              : sortLabels[memorySortBy]
                            : sortLabels[sortBy],
                      })}
                    </TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent align="end">
                    {activeView === 'memory-detail' && (
                      <DropdownMenuCheckboxItem
                        checked={memorySortBy === 'curated'}
                        onCheckedChange={() => setMemorySortBy('curated')}
                      >
                        {t('toolbar.sortCurated')}
                      </DropdownMenuCheckboxItem>
                    )}
                    {(Object.keys(sortLabels) as SortOption[]).map((key) => (
                      <DropdownMenuCheckboxItem
                        key={key}
                        checked={
                          activeView === 'memory-detail'
                            ? memorySortBy === key
                            : sortBy === key
                        }
                        onCheckedChange={() => {
                          if (activeView === 'memory-detail') {
                            setMemorySortBy(key)
                          } else {
                            setSortBy(key)
                          }
                        }}
                      >
                        {sortLabels[key]}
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
                  aria-label={t('toolbar.toggleMetadataInspector')}
                >
                  <Info className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('toolbar.inspectorTooltip')}</TooltipContent>
            </Tooltip>
          </>
        )}
      </div>
    </header>
  )
}
