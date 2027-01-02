import { useEffect, useMemo, useState } from 'react'
import {
  Camera,
  Copy,
  Crop,
  FolderMinus,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  Heart,
  Loader2,
  PanelRightClose,
  RotateCcw,
  ScanFace,
  SlidersHorizontal,
  UserMinus,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PersonNameCombobox } from '@/features/people/PersonNameCombobox'
import { useT } from '@/i18n'
import { localizeFaceLabel } from '@/i18n/localizeBackend'
import {
  cn,
  formatDateTime,
  formatDuration,
  formatFileSize,
  getExtensionLabel,
  hasCropChanges,
} from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'

export function MetadataInspector() {
  const t = useT()
  const backendMode = useBicasaStore((s) => s.backendMode)
  const open = useBicasaStore((s) => s.rightInspectorOpen)
  const isCropMode = useBicasaStore((s) => s.isCropMode)
  const width = useBicasaStore((s) => s.rightInspectorWidth)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const activeAlbumId = useBicasaStore((s) => s.activeAlbumId)
  const activePersonId = useBicasaStore((s) => s.activePersonId)
  const albums = useBicasaStore((s) => s.albums)
  const folders = useBicasaStore((s) => s.folders)
  const selectedMediaId = useBicasaStore((s) => s.selectedMediaId)
  const selectedMediaIds = useBicasaStore((s) => s.selectedMediaIds)
  const selectedPhotoFolderTrail = useBicasaStore((s) => s.selectedPhotoFolderTrail)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const persons = useBicasaStore((s) => s.persons)
  const plugins = useBicasaStore((s) => s.plugins)
  const editRecipes = useBicasaStore((s) => s.editRecipes)

  const toggleRightInspector = useBicasaStore((s) => s.toggleRightInspector)
  const toggleFavorite = useBicasaStore((s) => s.toggleFavorite)
  const batchSetFavorite = useBicasaStore((s) => s.batchSetFavorite)
  const clearMediaSelection = useBicasaStore((s) => s.clearMediaSelection)
  const openAddToAlbumDialog = useBicasaStore((s) => s.openAddToAlbumDialog)
  const openBatchExport = useBicasaStore((s) => s.openBatchExport)
  const removeMediaFromAlbum = useBicasaStore((s) => s.removeMediaFromAlbum)
  const batchRemoveMediaFromPerson = useBicasaStore((s) => s.batchRemoveMediaFromPerson)
  const navigateToFolderFromInspector = useBicasaStore((s) => s.navigateToFolderFromInspector)
  const navigateToPersonDetail = useBicasaStore((s) => s.navigateToPersonDetail)
  const renamePerson = useBicasaStore((s) => s.renamePerson)
  const scanSingleMediaFace = useBicasaStore((s) => s.scanSingleMediaFace)
  const isScanningSingleFace = useBicasaStore((s) => s.isScanningSingleFace)
  const resetCropRecipe = useBicasaStore((s) => s.resetCropRecipe)
  const enterCropMode = useBicasaStore((s) => s.enterCropMode)
  const revealInExplorer = useBicasaStore((s) => s.revealInExplorer)
  const pushToast = useBicasaStore((s) => s.pushToast)

  const [editingPersonId, setEditingPersonId] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')

  // Crop mode renders its own panel in CropEditor instead of MetadataInspector
  const isVisible = open && !isCropMode
  const isMultiSelectSummary = !lightboxMediaId && selectedMediaIds.length >= 2
  const activeId = lightboxMediaId ?? selectedMediaId

  useEffect(() => {
    setEditingPersonId(null)
    setNameDraft('')
  }, [activeId])
  const item = activeId ? mediaItems.find((m) => m.id === activeId) ?? null : null
  const recipe = item ? editRecipes[item.id] : undefined
  const isEdited = hasCropChanges(recipe)
  const decoderPlugin = item?.decoderPluginId
    ? plugins.find((p) => p.id === item.decoderPluginId)
    : undefined

  const multiItems = useMemo(() => {
    if (!isMultiSelectSummary) return []
    const idSet = new Set(selectedMediaIds)
    return mediaItems.filter((m) => idSet.has(m.id))
  }, [isMultiSelectSummary, selectedMediaIds, mediaItems])

  const multiSummary = useMemo(() => {
    let photoCount = 0
    let videoCount = 0
    let totalBytes = 0
    let anyUnfav = false
    let minTaken = ''
    let maxTaken = ''
    const folderIdSet = new Set<string>()
    for (const m of multiItems) {
      if (m.mediaType === 'video') videoCount += 1
      else photoCount += 1
      totalBytes += m.sizeBytes || 0
      if (!m.isFavorite) anyUnfav = true
      if (m.folderId) folderIdSet.add(m.folderId)
      if (m.takenAt) {
        if (!minTaken || m.takenAt < minTaken) minTaken = m.takenAt
        if (!maxTaken || m.takenAt > maxTaken) maxTaken = m.takenAt
      }
    }
    const onlyFolderId = folderIdSet.size === 1 ? Array.from(folderIdSet)[0] : null
    const folderLabel = onlyFolderId
      ? folders[onlyFolderId]?.name || t('inspector.unknownFolder')
      : t('inspector.multiFolderCount', { count: folderIdSet.size })
    const formatShortDate = (iso: string) => (iso.length >= 10 ? iso.slice(0, 10) : iso)
    const dateRange =
      minTaken && maxTaken
        ? formatShortDate(minTaken) === formatShortDate(maxTaken)
          ? formatShortDate(minTaken)
          : `${formatShortDate(minTaken)} – ${formatShortDate(maxTaken)}`
        : '—'
    return {
      photoCount,
      videoCount,
      totalBytes,
      anyUnfav,
      dateRange,
      folderLabel,
    }
  }, [multiItems, folders, t])

  const activeAlbum = activeAlbumId ? albums.find((a) => a.id === activeAlbumId) ?? null : null
  const activePerson = activePersonId ? persons.find((p) => p.id === activePersonId) ?? null : null

  const fallbackDirPath = useMemo(() => {
    if (!item) return ''
    const p = item.fullPath
    const idx = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
    return idx > 0 ? p.slice(0, idx) : p
  }, [item])

  const handleCopyPath = async () => {
    if (!item) return
    try {
      await navigator.clipboard.writeText(item.fullPath)
      pushToast(t('toast.pathCopiedFull'), 'success')
    } catch {
      pushToast(t('toast.pathFallback', { path: item.fullPath }), 'info')
    }
  }

  const handleCopyAllPaths = async () => {
    if (multiItems.length === 0) return
    const text = multiItems.map((m) => m.fullPath).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      pushToast(t('toast.pathsCopiedBatch', { count: multiItems.length }), 'success')
    } catch {
      pushToast(t('toast.pathFallback', { path: multiItems[0].fullPath }), 'info')
    }
  }

  return (
    <aside
      className={cn(
        'flex h-full shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] overflow-hidden sidebar-transition',
        !isVisible && 'border-l-0 opacity-0 pointer-events-none',
      )}
      style={{ width: isVisible ? width : 0 }}
      aria-hidden={!isVisible}
    >
      <div className="flex h-full flex-col" style={{ width }}>
        {/* Header */}
        <div className="chrome-select-none flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
          <span className="text-[13px] font-medium text-[var(--text-primary)]">{t('inspector.title')}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={toggleRightInspector}
                aria-label={t('inspector.collapseAria')}
              >
                <PanelRightClose className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('inspector.collapseTooltip')}</TooltipContent>
          </Tooltip>
        </div>

        {activeView === 'people' && !lightboxMediaId ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center text-[var(--text-muted)]">
            <p className="text-[12px] leading-relaxed">
              {t('inspector.peopleOverviewEmpty')}
            </p>
          </div>
        ) : isMultiSelectSummary && multiItems.length >= 2 ? (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
            {/* Section 1: Stacked preview + selected count */}
            <div className="space-y-2.5">
              <div className="relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-[8px] bg-[var(--bg-canvas)] ring-1 ring-[var(--border-subtle)]">
                {multiItems.slice(0, 3).reverse().map((m, revIdx, arr) => {
                  const stackIdx = arr.length - 1 - revIdx
                  const rot = stackIdx === 0 ? 0 : stackIdx === 1 ? -6 : 6
                  const tx = stackIdx === 0 ? 0 : stackIdx === 1 ? -14 : 14
                  return (
                    <img
                      key={m.id}
                      src={m.thumbUrl}
                      alt=""
                      className="absolute h-[74%] w-[58%] rounded-[6px] object-cover shadow-lg ring-1 ring-white/20"
                      style={{
                        transform: `translateX(${tx}px) rotate(${rot}deg)`,
                        zIndex: 10 - stackIdx,
                      }}
                    />
                  )
                })}
                {multiItems.length > 3 && (
                  <span className="pointer-events-none absolute bottom-2 right-2 z-20 rounded-full bg-black/70 px-2 py-0.5 tabular-nums text-[10px] font-semibold text-white backdrop-blur-sm">
                    +{multiItems.length - 3}
                  </span>
                )}
              </div>
              <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
                {t('inspector.multiSelectedTitle', { count: multiItems.length })}
              </h3>
            </div>

            {/* Section 2: 4 aggregate stats */}
            <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.multiComposition')}</span>
                <span className="tabular-nums text-[var(--text-primary)]">
                  {[
                    multiSummary.photoCount > 0
                      ? t('inspector.multiPhotos', { count: multiSummary.photoCount })
                      : '',
                    multiSummary.videoCount > 0
                      ? t('inspector.multiVideos', { count: multiSummary.videoCount })
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.multiTotalSize')}</span>
                <span className="tabular-nums text-[var(--text-primary)]">
                  {formatFileSize(multiSummary.totalBytes)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.multiDateRange')}</span>
                <span className="tabular-nums text-[var(--text-primary)]">
                  {multiSummary.dateRange}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.multiSourceFolder')}</span>
                <span className="max-w-[140px] truncate text-[var(--text-primary)]" title={multiSummary.folderLabel}>
                  {multiSummary.folderLabel}
                </span>
              </div>
            </div>

            {/* Section 3: 2x2 batch actions */}
            <div className="grid grid-cols-2 gap-1.5">
              <Button
                variant="default"
                size="sm"
                className="justify-start truncate"
                onClick={() => void batchSetFavorite(selectedMediaIds, multiSummary.anyUnfav)}
              >
                <Heart
                  className={cn(
                    'h-3.5 w-3.5 shrink-0',
                    multiSummary.anyUnfav ? 'text-[var(--danger)]' : 'fill-current text-[var(--danger)]',
                  )}
                />
                <span className="truncate">
                  {multiSummary.anyUnfav ? t('batch.favoriteAll') : t('batch.unfavoriteAll')}
                </span>
              </Button>
              <Button
                variant="default"
                size="sm"
                className="justify-start truncate"
                onClick={() => openAddToAlbumDialog(selectedMediaIds)}
              >
                <FolderPlus className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t('toolbar.addToAlbum')}</span>
              </Button>
              <Button
                variant="default"
                size="sm"
                className="justify-start truncate"
                onClick={() =>
                  openBatchExport(
                    t('inspector.multiSelectedTitle', { count: multiItems.length }),
                    selectedMediaIds,
                  )
                }
              >
                <FolderOutput className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t('memories.exportBtn')}</span>
              </Button>
              <Button
                variant="default"
                size="sm"
                className="justify-start truncate"
                onClick={() => void handleCopyAllPaths()}
              >
                <Copy className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t('inspector.copyAllPaths')}</span>
              </Button>
            </div>

            {/* Section 4: View-specific danger action + Clear selection */}
            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
              {activeView === 'album-detail' && activeAlbum && (
                <Button
                  variant="danger"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    void removeMediaFromAlbum(activeAlbum.id, selectedMediaIds).then(() => {
                      clearMediaSelection()
                    })
                  }}
                >
                  <FolderMinus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t('albums.removeFromAlbumBtn')}</span>
                </Button>
              )}
              {activeView === 'person-detail' && activePerson && (
                <Button
                  variant="danger"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    void batchRemoveMediaFromPerson(activePerson.id, selectedMediaIds).then(() => {
                      clearMediaSelection()
                    })
                  }}
                >
                  <UserMinus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t('batch.removeFromPersonShort')}</span>
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="w-full text-[var(--text-secondary)]"
                onClick={clearMediaSelection}
              >
                <X className="h-3.5 w-3.5" />
                {t('inspector.clearSelectionEsc')}
              </Button>
            </div>
          </div>
        ) : !item ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center text-[var(--text-muted)]">
            <p className="text-[12px]">{t('inspector.noSelection')}</p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
            {/* Thumbnail + filename */}
            <div className="space-y-2.5">
              <div className="relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-[8px] bg-[var(--bg-canvas)] ring-1 ring-[var(--border-subtle)]">
                <img
                  src={item.thumbUrl}
                  alt={item.filename}
                  className={cn(
                    'h-full w-full',
                    item.height > item.width ? 'object-contain' : 'object-cover',
                  )}
                  style={
                    backendMode === 'mock' && isEdited && recipe
                      ? {
                          transform: `rotate(${recipe.rotate90 + recipe.straightenDeg}deg) scale(${Math.max(1, 1 / Math.max(recipe.w, recipe.h))})`,
                        }
                      : undefined
                  }
                />
                <button
                  type="button"
                  onClick={() => toggleFavorite(item.id)}
                  className={cn(
                    'absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm transition-colors cursor-pointer',
                    item.isFavorite ? 'text-[var(--danger)]' : 'text-white/80 hover:text-white',
                  )}
                  aria-label={t('inspector.toggleFavorite')}
                >
                  <Heart className={cn('h-3.5 w-3.5', item.isFavorite && 'fill-current')} />
                </button>
              </div>

              <div>
                <h3 className="break-all text-[13px] font-medium text-[var(--text-primary)] leading-snug">
                  {item.filename}
                </h3>
                {selectedPhotoFolderTrail.length > 0 ? (
                  <div
                    className="mt-1 flex flex-wrap items-center gap-y-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]"
                    title={item.fullPath}
                  >
                    {selectedPhotoFolderTrail.map((step, i) => {
                      const label = i === 0 ? step.fullPath : step.name
                      const isCurrentFolderGrid =
                        !lightboxMediaId &&
                        activeView === 'folder' &&
                        activeFolderId === step.id &&
                        i === selectedPhotoFolderTrail.length - 1
                      return (
                        <span key={step.id} className="inline-flex min-w-0 items-center">
                          {i > 0 && (
                            <span className="mx-0.5 text-[var(--text-muted)]/60" aria-hidden="true">
                              \
                            </span>
                          )}
                          {isCurrentFolderGrid ? (
                            <span className="break-all text-[var(--text-muted)]">{label}</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => navigateToFolderFromInspector(step.id, item.id)}
                              className="break-all rounded-[3px] px-0.5 text-left transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] hover:underline cursor-pointer"
                            >
                              {label}
                            </button>
                          )}
                        </span>
                      )
                    })}
                  </div>
                ) : (
                  <p className="mt-1 break-all text-[11px] text-[var(--text-muted)]" title={item.fullPath}>
                    {fallbackDirPath}
                  </p>
                )}
                <div className="mt-2 flex items-center gap-1.5">
                  <Button variant="default" size="sm" onClick={handleCopyPath} className="flex-1 whitespace-nowrap">
                    <Copy className="h-3 w-3" />
                    {t('inspector.copyPath')}
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => revealInExplorer(item.fullPath)}
                    className="flex-1 whitespace-nowrap"
                  >
                    <FolderOpen className="h-3 w-3" />
                    {t('inspector.explorer')}
                  </Button>
                </div>
              </div>
            </div>

            {/* File metrics */}
            <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.takenAt')}</span>
                <span className="tabular-nums text-[var(--text-primary)]">{formatDateTime(item.takenAt)}</span>
              </div>
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.resolution')}</span>
                <span className="tabular-nums text-[var(--text-primary)]">
                  {item.width} × {item.height}
                </span>
              </div>
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.fileSize')}</span>
                <span className="tabular-nums text-[var(--text-primary)]">{formatFileSize(item.sizeBytes)}</span>
              </div>
              {item.mediaType === 'video' && item.durationMs && (
                <div className="flex items-center justify-between text-[12px]">
                  <span className="text-[var(--text-secondary)]">{t('inspector.duration')}</span>
                  <span className="tabular-nums text-[var(--text-primary)]">{formatDuration(item.durationMs)}</span>
                </div>
              )}
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-[var(--text-secondary)]">{t('inspector.formatAndDecoder')}</span>
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                    {getExtensionLabel(item.ext)}
                  </span>
                  {decoderPlugin ? (
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 text-[10px] font-medium',
                        decoderPlugin.enabled
                          ? 'bg-[var(--success-soft)] text-[var(--success-text)]'
                          : 'bg-[var(--warning-soft)] text-[var(--warning-text)]',
                      )}
                    >
                      {decoderPlugin.enabled ? t('inspector.pluginEnabled') : t('inspector.pluginDisabled')}
                    </span>
                  ) : item.ext === '.tif' || item.ext === '.tiff' ? (
                    <span className="text-[11px] text-[var(--accent-text)]">{t('inspector.builtinPreviewTranscode')}</span>
                  ) : (
                    <span className="text-[11px] text-[var(--text-muted)]">{t('inspector.nativeDecode')}</span>
                  )}
                </div>
              </div>
            </div>

            {/* Apple-style compact EXIF card */}
            {item.exif && (
              <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
                  <Camera className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <div className="min-w-0">
                    <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                      {item.exif.camera}
                    </div>
                    {item.exif.lens && (
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {item.exif.lens}
                      </div>
                    )}
                    {item.exif.codec && (
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {item.exif.codec}
                      </div>
                    )}
                  </div>
                </div>
                {item.mediaType === 'image' && (
                  <div className="grid grid-cols-4 divide-x divide-[var(--border-subtle)] text-center py-2">
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">{t('inspector.exifIso')}</div>
                      <div className="tabular-nums text-[12px] font-medium text-[var(--text-primary)]">
                        {item.exif.iso}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">{t('inspector.exifFocal')}</div>
                      <div className="tabular-nums text-[12px] font-medium text-[var(--text-primary)]">
                        {item.exif.focalLength?.replace(' mm', 'mm')}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">{t('inspector.exifAperture')}</div>
                      <div className="tabular-nums text-[12px] font-medium text-[var(--text-primary)]">
                        {item.exif.aperture}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">{t('inspector.exifShutter')}</div>
                      <div className="tabular-nums text-[11px] font-medium text-[var(--text-primary)]">
                        {item.exif.shutterSpeed?.replace(' s', 's')}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Detected Faces */}
            {item.faces.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                    {t('inspector.detectedPeople', { count: item.faces.length })}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {item.faces.map((face) => {
                    const person = face.personId
                      ? persons.find((p) => p.id === face.personId)
                      : undefined
                    const displayName = localizeFaceLabel(person, face, t)
                    const isUnnamed = person ? person.isUnnamed : Boolean(face.personIsUnnamed ?? true)
                    const isEditing = person ? editingPersonId === person.id : false
                    const avatarSrc = face.thumbUrl ?? person?.coverAvatarUrl
                    return (
                      <div
                        key={face.id}
                        className="flex items-center gap-2.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                      >
                        {avatarSrc ? (
                          <img
                            src={avatarSrc}
                            alt={displayName}
                            className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-[var(--border-subtle)]"
                          />
                        ) : (
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-canvas)] text-[10px] text-[var(--text-muted)] ring-1 ring-[var(--border-subtle)]">
                            {t('inspector.faceShort')}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          {person && isEditing ? (
                            <PersonNameCombobox
                              inputId="inspector-rename-input"
                              inputName="personName"
                              value={nameDraft}
                              onChange={setNameDraft}
                              excludePersonId={person.id}
                              allowEmptySubmit={!isUnnamed}
                              createRowMode="name"
                              dropdownMode="portal"
                              autoCancelOnBlur
                              autoFocus
                              compact
                              placeholder={t('people.nameInputPlaceholder')}
                              submitTitle={t('grid.saveNameTitle')}
                              onSubmitText={(val) => {
                                const trimmed = val.trim()
                                if (trimmed || !isUnnamed) {
                                  if (isUnnamed || trimmed !== person.name) {
                                    renamePerson(person.id, trimmed)
                                  }
                                }
                                setEditingPersonId(null)
                              }}
                              onSelectPerson={(cand) => {
                                renamePerson(person.id, cand.name, { preferredTargetId: cand.id })
                                setEditingPersonId(null)
                              }}
                              onCancel={() => setEditingPersonId(null)}
                            />
                          ) : person ? (
                            <>
                              <button
                                type="button"
                                onClick={() => navigateToPersonDetail(person.id)}
                                className="block truncate text-[12px] font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] cursor-pointer"
                              >
                                {displayName}
                              </button>
                              <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                                {t('inspector.confidence', { pct: Math.round(face.confidence * 100) })}
                              </span>
                            </>
                          ) : (
                            <>
                              <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                {displayName}
                              </div>
                              <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                                {t('inspector.confidence', { pct: Math.round(face.confidence * 100) })}
                              </span>
                            </>
                          )}
                        </div>
                        {person && !isEditing && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPersonId(person.id)
                              setNameDraft(isUnnamed ? '' : person.name)
                            }}
                            className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {isUnnamed ? t('inspector.nameAction') : t('inspector.renameAction')}
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : backendMode === 'tauri' &&
              item.mediaType === 'image' &&
              (item.faceScanStatus === 0 || item.faceScanStatus === 3 || item.faceScanStatus === undefined) ? (
              <div className="flex items-center justify-between gap-2 rounded-[10px] border border-dashed border-[var(--border-subtle)] px-3 py-2.5 text-[12px] text-[var(--text-muted)]">
                <span className="truncate">{t('inspector.notScannedFaces')}</span>
                <Button
                  variant="default"
                  size="sm"
                  disabled={isScanningSingleFace}
                  onClick={() => void scanSingleMediaFace(item.id)}
                  className="gap-1.5 whitespace-nowrap"
                >
                  {isScanningSingleFace ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  ) : (
                    <ScanFace className="h-3.5 w-3.5" />
                  )}
                  <span>{t('inspector.detectFaces')}</span>
                </Button>
              </div>
            ) : null}

            {/* Non-destructive Edit History */}
            {item.mediaType === 'image' && (
              <div className="space-y-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  {t('inspector.editHistory')}
                </span>
                {isEdited && recipe ? (
                  <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="flex items-center gap-1.5 text-[var(--text-primary)]">
                        <Crop className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {t('inspector.cropAndRotate')}
                      </span>
                      <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                        {recipe.aspectPreset === 'free' ? t('inspector.aspectFree') : recipe.aspectPreset}
                        {recipe.straightenDeg !== 0 ? ` · ${recipe.straightenDeg.toFixed(1)}°` : ''}
                        {recipe.rotate90 !== 0 ? ` · ${recipe.rotate90}°` : ''}
                      </span>
                    </div>
                    <div className="flex gap-1.5">
                      <Button variant="default" size="sm" onClick={enterCropMode} className="flex-1 gap-1.5 whitespace-nowrap">
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        <span>{t('common.edit')}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => resetCropRecipe(item.id)}
                        className="whitespace-nowrap text-[var(--text-secondary)] hover:text-[var(--danger-text)]"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {t('inspector.restoreOriginal')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 rounded-[10px] border border-dashed border-[var(--border-subtle)] px-3 py-2.5 text-[12px] text-[var(--text-muted)]">
                    <span className="truncate">{t('inspector.noEdits')}</span>
                    <Button variant="default" size="sm" onClick={enterCropMode} className="gap-1.5 whitespace-nowrap">
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>{t('common.edit')}</span>
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}
