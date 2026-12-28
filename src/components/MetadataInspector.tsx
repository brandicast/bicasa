import { useEffect, useState } from 'react'
import {
  Camera,
  Copy,
  Crop,
  FolderOpen,
  Heart,
  Loader2,
  PanelRightClose,
  RotateCcw,
  ScanFace,
  SlidersHorizontal,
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
  const selectedMediaId = useBicasaStore((s) => s.selectedMediaId)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const persons = useBicasaStore((s) => s.persons)
  const plugins = useBicasaStore((s) => s.plugins)
  const editRecipes = useBicasaStore((s) => s.editRecipes)

  const toggleRightInspector = useBicasaStore((s) => s.toggleRightInspector)
  const toggleFavorite = useBicasaStore((s) => s.toggleFavorite)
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

  const handleCopyPath = async () => {
    if (!item) return
    try {
      await navigator.clipboard.writeText(item.fullPath)
      pushToast(t('toast.pathCopiedFull'), 'success')
    } catch {
      pushToast(t('toast.pathFallback', { path: item.fullPath }), 'info')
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
                <p className="mt-1 break-all text-[11px] text-[var(--text-muted)]">
                  {item.fullPath}
                </p>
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
